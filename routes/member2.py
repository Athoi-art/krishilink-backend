# routes/member2.py
# Member 2: Warehouse, Inventory (FIFO) & Orders
# Flask version of member2.js. Mounted at /api/warehouse-orders

from datetime import date, datetime
from decimal import Decimal

import mysql.connector
from flask import Blueprint, g, jsonify, request

from db import get_conn
from middleware import require_role, verify_token

member2_bp = Blueprint("member2", __name__)

WH = ("admin", "warehouse_manager")
STAFF = ("admin", "warehouse_manager", "dispatcher", "finance_officer",
         "quality_inspector", "collection_officer")

# grade = latest verified grade, else initial grade
GRADE_SQL = """COALESCE((SELECT qi.verified_grade FROM quality_inspection qi
  WHERE qi.lot_id = l.lot_id ORDER BY qi.inspected_at DESC, qi.inspection_id DESC LIMIT 1), l.initial_grade)"""
EXPIRY_SQL = "DATE_ADD(l.harvest_date, INTERVAL l.shelf_life_days DAY)"
NOT_EXPIRED = f"{EXPIRY_SQL} >= CURDATE()"


# ---------------------------------------------------------------
# helpers
# ---------------------------------------------------------------
class HttpError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def ser(obj):
    """Make DB values JSON friendly."""
    if isinstance(obj, Decimal):
        return float(obj)
    if isinstance(obj, (datetime, date)):
        return obj.isoformat(sep=" ") if isinstance(obj, datetime) else obj.isoformat()
    if isinstance(obj, dict):
        return {k: ser(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [ser(v) for v in obj]
    return obj


def handle(fn):
    """Turn HttpError / SQL errors into JSON responses."""
    from functools import wraps

    @wraps(fn)
    def wrapper(*args, **kwargs):
        try:
            return fn(*args, **kwargs)
        except HttpError as e:
            return jsonify({"error": e.message}), e.status
        except mysql.connector.Error as e:
            if getattr(e, "sqlstate", None) == "45000":
                return jsonify({"error": e.msg}), 409
            print(e)
            return jsonify({"error": "Server error", "detail": str(e)}), 500
        except Exception as e:  # noqa
            print(e)
            return jsonify({"error": "Server error", "detail": str(e)}), 500
    return wrapper


def uid():
    return g.user["user_id"]


def body():
    return request.get_json(silent=True) or {}


def to_num(v):
    try:
        return Decimal(str(v))
    except Exception:
        return Decimal(0)


def read_query(sql, params=()):
    conn = get_conn()
    cur = conn.cursor(dictionary=True)
    try:
        cur.execute(sql, params)
        return cur.fetchall()
    finally:
        cur.close()
        conn.close()


def with_tx(fn):
    conn = get_conn()
    conn.start_transaction()
    cur = conn.cursor(dictionary=True)
    try:
        out = fn(cur)
        conn.commit()
        return out
    except Exception:
        conn.rollback()
        raise
    finally:
        cur.close()
        conn.close()


def one(cur, sql, params=()):
    cur.execute(sql, params)
    return cur.fetchone()


def many(cur, sql, params=()):
    cur.execute(sql, params)
    return cur.fetchall()


# ===============================================================
# 1. WAREHOUSE
# ===============================================================

@member2_bp.route("/warehouses", methods=["GET"])
@verify_token
@require_role(*STAFF)
@handle
def list_warehouses():
    rows = read_query("""
        SELECT w.warehouse_id, w.name, w.warehouse_type, w.capacity, d.district_name,
               COALESCE(SUM(s.quantity),0) AS used_qty,
               w.capacity - COALESCE(SUM(s.quantity),0) AS available_qty
          FROM warehouse w
          JOIN district d ON d.district_id = w.district_id
          LEFT JOIN stored_at s ON s.warehouse_id = w.warehouse_id
         GROUP BY w.warehouse_id, w.name, w.warehouse_type, w.capacity, d.district_name
         ORDER BY w.warehouse_id""")
    return jsonify(ser(rows))


@member2_bp.route("/warehouses", methods=["POST"])
@verify_token
@require_role(*WH)
@handle
def create_warehouse():
    d = body()
    name = d.get("name")
    capacity = to_num(d.get("capacity"))
    wtype = d.get("warehouse_type")
    district_id = d.get("district_id")
    if not name or not capacity > 0 or wtype not in ("regular", "cold") or not district_id:
        raise HttpError(400, "name, capacity (>0), warehouse_type (regular|cold), district_id required")

    def run(cur):
        cur.execute(
            "INSERT INTO warehouse (name, capacity, warehouse_type, district_id) VALUES (%s,%s,%s,%s)",
            (name, capacity, wtype, district_id))
        return cur.lastrowid

    new_id = with_tx(run)
    return jsonify({"warehouse_id": new_id, "message": "Warehouse created"}), 201


@member2_bp.route("/warehouses/<int:wid>/stock", methods=["GET"])
@verify_token
@require_role(*STAFF)
@handle
def warehouse_stock(wid):
    rows = read_query(f"""
        SELECT s.lot_id, c.crop_name, {GRADE_SQL} AS grade, s.quantity,
               l.intake_date, {EXPIRY_SQL} AS expiry_date, l.status
          FROM stored_at s
          JOIN lot l ON l.lot_id = s.lot_id
          JOIN crop c ON c.crop_id = l.crop_id
         WHERE s.warehouse_id = %s AND s.quantity > 0
         ORDER BY l.intake_date ASC, l.lot_id ASC""", (wid,))
    return jsonify(ser(rows))


# ===============================================================
# 2. INVENTORY (FIFO)
# ===============================================================

@member2_bp.route("/inventory/summary", methods=["GET"])
@verify_token
@handle
def inventory_summary():
    rows = read_query(f"""
        SELECT crop_id, crop_name, grade, SUM(quantity) AS available_qty, COUNT(DISTINCT lot_id) AS lots
          FROM (
            SELECT l.lot_id, l.crop_id, c.crop_name, s.quantity, {GRADE_SQL} AS grade
              FROM stored_at s JOIN lot l ON l.lot_id = s.lot_id JOIN crop c ON c.crop_id = l.crop_id
             WHERE l.status = 'approved' AND s.quantity > 0 AND {NOT_EXPIRED}
          ) t
         GROUP BY crop_id, crop_name, grade
         ORDER BY crop_name, grade""")
    return jsonify(ser(rows))


@member2_bp.route("/inventory/fifo", methods=["GET"])
@verify_token
@require_role(*STAFF)
@handle
def inventory_fifo():
    crop_id = request.args.get("crop_id")
    grade = request.args.get("grade") or None
    if not crop_id:
        raise HttpError(400, "crop_id required (grade optional)")
    rows = read_query(f"""
        SELECT * FROM (
           SELECT s.lot_id, s.warehouse_id, s.quantity, l.intake_date, {GRADE_SQL} AS grade
             FROM stored_at s JOIN lot l ON l.lot_id = s.lot_id
            WHERE l.crop_id = %s AND l.status = 'approved' AND s.quantity > 0 AND {NOT_EXPIRED}
        ) t
         WHERE (%s IS NULL OR grade = %s)
         ORDER BY intake_date ASC, lot_id ASC, warehouse_id ASC""",
        (crop_id, grade, grade))
    return jsonify(ser(rows))


# ===============================================================
# 3. ORDERS
# ===============================================================

def add_history(cur, order_id, user_id, old_status, new_status, remarks):
    r = one(cur, "SELECT COALESCE(MAX(history_seq_no),0) + 1 AS n FROM order_status_history WHERE order_id = %s",
            (order_id,))
    cur.execute(
        """INSERT INTO order_status_history (order_id, history_seq_no, changed_by, old_status, new_status, remarks)
           VALUES (%s,%s,%s,%s,%s,%s)""",
        (order_id, r["n"], user_id, old_status, new_status, remarks or None))


def allocate_fifo(cur, order_id, seq, crop_id, grade, qty):
    """Take stock from the oldest lots first."""
    lots = many(cur, f"""
        SELECT s.lot_id, s.warehouse_id, s.quantity
          FROM stored_at s JOIN lot l ON l.lot_id = s.lot_id
         WHERE l.crop_id = %s AND l.status = 'approved' AND s.quantity > 0
           AND {NOT_EXPIRED} AND {GRADE_SQL} = %s
         ORDER BY l.intake_date ASC, l.lot_id ASC, s.warehouse_id ASC
         FOR UPDATE""", (crop_id, grade))

    remaining = to_num(qty)
    touched = set()
    for r in lots:
        if remaining <= 0:
            break
        take = min(remaining, to_num(r["quantity"]))
        cur.execute("UPDATE stored_at SET quantity = quantity - %s WHERE lot_id = %s AND warehouse_id = %s",
                    (take, r["lot_id"], r["warehouse_id"]))
        cur.execute(
            """INSERT INTO lot_allocation (order_id, item_seq_no, lot_id, warehouse_id, allocated_qty)
               VALUES (%s,%s,%s,%s,%s)""", (order_id, seq, r["lot_id"], r["warehouse_id"], take))
        touched.add(r["lot_id"])
        remaining -= take

    if remaining > 0:
        raise HttpError(409, f"Not enough stock for crop {crop_id} grade {grade}. Short by {remaining} kg")

    if touched:
        marks = ",".join(["%s"] * len(touched))
        cur.execute(
            f"""UPDATE lot l SET l.status = 'depleted'
                 WHERE l.lot_id IN ({marks})
                   AND (SELECT COALESCE(SUM(quantity),0) FROM stored_at WHERE lot_id = l.lot_id) = 0""",
            tuple(touched))


# Place an order (wholesaler)
# Body: {"district_id": 2, "items": [{"crop_id": 1, "requested_grade": "A", "quantity": 1200}]}
@member2_bp.route("/orders", methods=["POST"])
@verify_token
@require_role("wholesaler")
@handle
def place_order():
    d = body()
    district_id = d.get("district_id")
    items = d.get("items")
    if not district_id or not isinstance(items, list) or len(items) == 0:
        raise HttpError(400, "district_id and a non-empty items array are required")
    for it in items:
        if (not it.get("crop_id") or it.get("requested_grade") not in ("A", "B", "C")
                or not to_num(it.get("quantity")) > 0):
            raise HttpError(400, "Each item needs crop_id, requested_grade (A|B|C), quantity (>0)")

    def run(cur):
        w = one(cur, "SELECT wholesaler_id, credit_limit FROM wholesaler WHERE user_id = %s FOR UPDATE", (uid(),))
        if not w:
            raise HttpError(403, "No wholesaler profile linked to this user")

        # price ceiling check
        total = Decimal(0)
        priced = []
        for it in items:
            rule = one(cur, """
                SELECT ceiling_price FROM price_rule
                 WHERE crop_id = %s AND district_id = %s AND effective_from <= CURDATE()
                   AND (effective_to IS NULL OR effective_to >= CURDATE())
                 ORDER BY effective_from DESC LIMIT 1""", (it["crop_id"], district_id))
            if not rule:
                raise HttpError(400, f"No active price rule for crop {it['crop_id']} in district {district_id}")
            ceiling = to_num(rule["ceiling_price"])
            price = to_num(it["unit_price"]) if it.get("unit_price") is not None else ceiling
            if not price > 0:
                raise HttpError(400, "unit_price must be > 0")
            if price > ceiling:
                raise HttpError(400, f"unit_price {price} is above ceiling {ceiling}")
            qty = to_num(it["quantity"])
            total += price * qty
            priced.append({**it, "unit_price": price, "quantity": qty})

        # credit limit check
        o = one(cur, """
            SELECT COALESCE(SUM(oi.quantity * oi.unit_price),0) AS outstanding
              FROM orders o JOIN order_item oi ON oi.order_id = o.order_id
             WHERE o.wholesaler_id = %s AND o.status NOT IN ('Settled','Expired')""", (w["wholesaler_id"],))
        outstanding = to_num(o["outstanding"])
        limit = to_num(w["credit_limit"])
        if outstanding + total > limit:
            raise HttpError(409, f"Credit limit exceeded. Limit {limit}, outstanding {outstanding}, this order {total:.2f}")

        cur.execute(
            """INSERT INTO orders (wholesaler_id, district_id, reserved_until)
               VALUES (%s,%s,DATE_ADD(NOW(), INTERVAL 24 HOUR))""", (w["wholesaler_id"], district_id))
        order_id = cur.lastrowid

        seq = 1
        for it in priced:
            cur.execute(
                """INSERT INTO order_item (order_id, item_seq_no, crop_id, requested_grade, quantity, unit_price)
                   VALUES (%s,%s,%s,%s,%s,%s)""",
                (order_id, seq, it["crop_id"], it["requested_grade"], it["quantity"], it["unit_price"]))
            allocate_fifo(cur, order_id, seq, it["crop_id"], it["requested_grade"], it["quantity"])
            seq += 1
        add_history(cur, order_id, uid(), None, "Placed", "Order placed, stock reserved (FIFO)")
        return {"order_id": order_id, "total_amount": float(round(total, 2))}

    result = with_tx(run)
    return jsonify({**result, "status": "Placed"}), 201


# List orders (wholesaler sees only their own)
@member2_bp.route("/orders", methods=["GET"])
@verify_token
@handle
def list_orders():
    params = []
    where = "WHERE 1=1"
    role = g.user["role"]
    if role == "wholesaler":
        where += " AND w.user_id = %s"
        params.append(uid())
    elif role not in STAFF:
        raise HttpError(403, "Forbidden for your role")
    status = request.args.get("status")
    if status:
        where += " AND o.status = %s"
        params.append(status)
    rows = read_query(f"""
        SELECT o.order_id, o.status, o.order_date, d.district_name, w.business_name,
               COALESCE(SUM(oi.quantity * oi.unit_price),0) AS total_amount
          FROM orders o
          JOIN wholesaler w ON w.wholesaler_id = o.wholesaler_id
          JOIN district d ON d.district_id = o.district_id
          LEFT JOIN order_item oi ON oi.order_id = o.order_id
          {where}
         GROUP BY o.order_id, o.status, o.order_date, d.district_name, w.business_name
         ORDER BY o.order_id DESC""", tuple(params))
    return jsonify(ser(rows))


# Order details: items, FIFO allocations, status history
@member2_bp.route("/orders/<int:oid>", methods=["GET"])
@verify_token
@handle
def order_details(oid):
    orders = read_query("""
        SELECT o.*, w.user_id AS wholesaler_user, w.business_name
          FROM orders o JOIN wholesaler w ON w.wholesaler_id = o.wholesaler_id
         WHERE o.order_id = %s""", (oid,))
    if not orders:
        raise HttpError(404, "Order not found")
    order = orders[0]
    role = g.user["role"]
    if role == "wholesaler" and order["wholesaler_user"] != uid():
        raise HttpError(403, "Not your order")
    if role != "wholesaler" and role not in STAFF:
        raise HttpError(403, "Forbidden for your role")

    items = read_query("""
        SELECT oi.*, c.crop_name FROM order_item oi JOIN crop c ON c.crop_id = oi.crop_id
         WHERE oi.order_id = %s ORDER BY oi.item_seq_no""", (oid,))
    allocations = read_query("""
        SELECT la.item_seq_no, la.lot_id, la.warehouse_id, la.allocated_qty, l.intake_date
          FROM lot_allocation la JOIN lot l ON l.lot_id = la.lot_id
         WHERE la.order_id = %s ORDER BY la.item_seq_no, l.intake_date, la.lot_id""", (oid,))
    history = read_query(
        "SELECT * FROM order_status_history WHERE order_id = %s ORDER BY history_seq_no", (oid,))
    return jsonify(ser({"order": order, "items": items, "allocations": allocations, "history": history}))


# Status flow and who may do each step
FLOW = {
    "Placed":     {"next": "Graded",     "roles": ("admin", "quality_inspector", "warehouse_manager")},
    "Graded":     {"next": "Loaded",     "roles": ("admin", "warehouse_manager", "dispatcher")},
    "Loaded":     {"next": "In Transit", "roles": ("admin", "dispatcher")},
    "In Transit": {"next": "Delivered",  "roles": ("admin", "dispatcher")},
    "Delivered":  {"next": "Settled",    "roles": ("admin", "finance_officer")},
}


@member2_bp.route("/orders/<int:oid>/status", methods=["PUT"])
@verify_token
@require_role(*STAFF)
@handle
def update_status(oid):
    d = body()
    status = d.get("status")
    remarks = d.get("remarks")

    def run(cur):
        o = one(cur, "SELECT * FROM orders WHERE order_id = %s FOR UPDATE", (oid,))
        if not o:
            raise HttpError(404, "Order not found")
        step = FLOW.get(o["status"])
        if not step:
            raise HttpError(409, f"Order is {o['status']}; no further change allowed")
        if status != step["next"]:
            raise HttpError(409, f"From {o['status']} the only next status is {step['next']}")
        if g.user["role"] not in step["roles"]:
            raise HttpError(403, f"Role {g.user['role']} cannot move order to {status}")
        cur.execute("UPDATE orders SET status = %s WHERE order_id = %s", (status, oid))
        add_history(cur, oid, uid(), o["status"], status, remarks)

    with_tx(run)
    return jsonify({"message": f"Order moved to {status}"})


# Cancel (Placed or Graded only): stock goes back to the warehouse
@member2_bp.route("/orders/<int:oid>/cancel", methods=["POST"])
@verify_token
@handle
def cancel_order(oid):
    def run(cur):
        o = one(cur, """
            SELECT o.*, w.user_id AS wholesaler_user FROM orders o
              JOIN wholesaler w ON w.wholesaler_id = o.wholesaler_id
             WHERE o.order_id = %s FOR UPDATE""", (oid,))
        if not o:
            raise HttpError(404, "Order not found")
        role = g.user["role"]
        is_owner = role == "wholesaler" and o["wholesaler_user"] == uid()
        if not is_owner and role not in WH:
            raise HttpError(403, "Not allowed to cancel this order")
        if o["status"] not in ("Placed", "Graded"):
            raise HttpError(409, f"Cannot cancel an order that is {o['status']}")

        allocs = many(cur, "SELECT lot_id, warehouse_id, allocated_qty FROM lot_allocation WHERE order_id = %s",
                      (oid,))
        for a in allocs:
            cur.execute("UPDATE stored_at SET quantity = quantity + %s WHERE lot_id = %s AND warehouse_id = %s",
                        (a["allocated_qty"], a["lot_id"], a["warehouse_id"]))
            cur.execute("UPDATE lot SET status = 'approved' WHERE lot_id = %s AND status = 'depleted'",
                        (a["lot_id"],))
        cur.execute("UPDATE orders SET status = 'Expired', reserved_until = NULL WHERE order_id = %s", (oid,))
        add_history(cur, oid, uid(), o["status"], "Expired", "Cancelled")

    with_tx(run)
    return jsonify({"message": "Order cancelled and stock released"})



# Lots that are expired or expiring soon
@member2_bp.route("/inventory/expiring", methods=["GET"])
@verify_token
@require_role(*STAFF)
@handle
def expiring_lots():
    days = request.args.get("days", 7, type=int)
    rows = read_query(f"""
        SELECT s.lot_id, c.crop_name, s.warehouse_id, s.quantity,
               {EXPIRY_SQL} AS expiry_date
          FROM stored_at s
          JOIN lot l ON l.lot_id = s.lot_id
          JOIN crop c ON c.crop_id = l.crop_id
         WHERE s.quantity > 0
           AND {EXPIRY_SQL} <= DATE_ADD(CURDATE(), INTERVAL %s DAY)
         ORDER BY expiry_date""", (days,))
    return jsonify(ser(rows))


# ===============================================================
# 4. STOCK-IN AND TRANSFER
# ===============================================================

def check_storage(cur, lot_id, wid):
    w = one(cur, "SELECT warehouse_type FROM warehouse WHERE warehouse_id=%s FOR UPDATE", (wid,))
    if not w:
        raise HttpError(404, "Warehouse not found")
    c = one(cur, """SELECT c.requires_cold_chain FROM lot l
        JOIN crop c ON c.crop_id = l.crop_id WHERE l.lot_id=%s""", (lot_id,))
    if not c:
        raise HttpError(404, "Lot not found")
    if c["requires_cold_chain"] and w["warehouse_type"] != "cold":
        raise HttpError(409, "This crop needs cold storage")


def add_stock(cur, lot_id, wid, qty):
    cur.execute("""INSERT INTO stored_at (lot_id, warehouse_id, quantity) VALUES (%s,%s,%s)
        ON DUPLICATE KEY UPDATE quantity = quantity + VALUES(quantity)""", (lot_id, wid, qty))


@member2_bp.route("/inventory/stock-in", methods=["POST"])
@verify_token
@require_role(*WH)
@handle
def stock_in():
    d = body()
    lot_id, wid = d.get("lot_id"), d.get("warehouse_id")

    def run(cur):
        lot = one(cur, "SELECT weight_kg, status FROM lot WHERE lot_id=%s FOR UPDATE", (lot_id,))
        if not lot or lot["status"] in ("rejected", "spoiled"):
            raise HttpError(409, "Lot not found or not usable")
        check_storage(cur, lot_id, wid)
        if one(cur, "SELECT 1 AS x FROM stored_at WHERE lot_id=%s LIMIT 1", (lot_id,)):
            raise HttpError(409, "Lot is already stored")
        add_stock(cur, lot_id, wid, lot["weight_kg"])

    with_tx(run)
    return jsonify({"message": "Lot stored"}), 201


@member2_bp.route("/inventory/transfer", methods=["POST"])
@verify_token
@require_role(*WH)
@handle
def transfer_stock():
    d = body()
    lot_id = d.get("lot_id")
    src, dst = d.get("from_warehouse_id"), d.get("to_warehouse_id")
    qty = to_num(d.get("quantity"))
    if not lot_id or not src or not dst or src == dst or not qty > 0:
        raise HttpError(400, "lot_id, two different warehouses and quantity (>0) required")

    def run(cur):
        check_storage(cur, lot_id, dst)
        s = one(cur, "SELECT quantity FROM stored_at WHERE lot_id=%s AND warehouse_id=%s FOR UPDATE",
                (lot_id, src))
        if not s or s["quantity"] < qty:
            raise HttpError(409, "Not enough stock in source warehouse")
        cur.execute("UPDATE stored_at SET quantity = quantity - %s WHERE lot_id=%s AND warehouse_id=%s",
                    (qty, lot_id, src))
        add_stock(cur, lot_id, dst, qty)
        cur.execute("""INSERT INTO transfer (lot_id, from_warehouse_id, to_warehouse_id,
            quantity, transfer_date, status) VALUES (%s,%s,%s,%s,NOW(),'completed')""",
            (lot_id, src, dst, qty))

    with_tx(run)
    return jsonify({"message": "Stock transferred"})


@member2_bp.route("/inventory/transfers", methods=["GET"])
@verify_token
@require_role(*STAFF)
@handle
def transfer_history():
    return jsonify(ser(read_query("SELECT * FROM transfer ORDER BY transfer_id DESC")))


# ===============================================================
# 5. PRICE RULES (with history) AND CREDIT LIMIT
# ===============================================================

@member2_bp.route("/price-rules", methods=["GET"])
@verify_token
@handle
def list_price_rules():
    return jsonify(ser(read_query("SELECT * FROM price_rule ORDER BY crop_id, district_id, effective_from")))


# Add or change a ceiling price. The old rule is closed, never overwritten.
@member2_bp.route("/price-rules", methods=["POST"])
@verify_token
@require_role("admin")
@handle
def set_price_rule():
    d = body()
    crop_id, district_id = d.get("crop_id"), d.get("district_id")
    price = to_num(d.get("ceiling_price"))
    try:
        start = date.fromisoformat(str(d.get("effective_from") or date.today()))
    except ValueError:
        raise HttpError(400, "effective_from must be YYYY-MM-DD")
    if not crop_id or not district_id or not price > 0:
        raise HttpError(400, "crop_id, district_id and ceiling_price (>0) required")

    def run(cur):
        old = one(cur, """SELECT rate_id, ceiling_price, effective_from FROM price_rule
            WHERE crop_id=%s AND district_id=%s ORDER BY effective_from DESC LIMIT 1 FOR UPDATE""",
                  (crop_id, district_id))
        if old:
            if start <= old["effective_from"]:
                raise HttpError(409, f"effective_from must be after {old['effective_from']}")
            cur.execute("UPDATE price_rule SET effective_to = DATE_SUB(%s, INTERVAL 1 DAY) WHERE rate_id=%s",
                        (start, old["rate_id"]))
        cur.execute("""INSERT INTO price_rule (crop_id, district_id, ceiling_price, effective_from)
            VALUES (%s,%s,%s,%s)""", (crop_id, district_id, price, start))
        rate_id = cur.lastrowid
        cur.execute("""INSERT INTO audit_log (user_id, rate_id, entity_name, action_type, field_name,
            old_value, new_value) VALUES (%s,%s,'price_rule',%s,'ceiling_price',%s,%s)""",
                    (uid(), rate_id, "UPDATE" if old else "INSERT",
                     str(old["ceiling_price"]) if old else None, str(price)))
        return rate_id

    rate_id = with_tx(run)
    return jsonify({"rate_id": rate_id, "message": "Price rule saved"}), 201


@member2_bp.route("/price-rules/history", methods=["GET"])
@verify_token
@require_role("admin")
@handle
def price_history():
    return jsonify(ser(read_query("""
        SELECT p.rate_id, p.crop_id, p.district_id, a.old_value, a.new_value,
               p.effective_from, u.full_name AS changed_by, a.changed_at
          FROM audit_log a
          JOIN price_rule p ON p.rate_id = a.rate_id
          JOIN app_user u ON u.user_id = a.user_id
         WHERE a.entity_name = 'price_rule'
         ORDER BY a.log_id""")))


@member2_bp.route("/wholesalers/<int:whid>/credit-limit", methods=["PUT"])
@verify_token
@require_role("admin")
@handle
def set_credit_limit(whid):
    raw = body().get("credit_limit")
    limit = to_num(raw)
    if raw is None or not limit >= 0:
        raise HttpError(400, "credit_limit (0 or more) required")

    def run(cur):
        if not one(cur, "SELECT wholesaler_id FROM wholesaler WHERE wholesaler_id=%s FOR UPDATE", (whid,)):
            raise HttpError(404, "Wholesaler not found")
        cur.execute("UPDATE wholesaler SET credit_limit=%s WHERE wholesaler_id=%s", (limit, whid))

    with_tx(run)
    return jsonify({"message": "Credit limit updated"})
