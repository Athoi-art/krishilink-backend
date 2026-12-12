const express = require('express');
const router = express.Router();
const db = require('../db');
const { verifyToken, requireRole } = require('../middleware');

// routes/member2.js
// Member 2: Warehouse, Inventory (FIFO) & Orders

const express = require('express');
const router = express.Router();

// ---- ADAPTER: match these to your db.js / middleware.js ----
const db = require('../db');
const pool = db.pool || db;                       // mysql2 promise pool
const mw = require('../middleware');
const authenticate = mw.authenticate || mw.verifyToken || mw.auth;
const uid = (req) => req.user.user_id ?? req.user.id;
const allow = (...roles) => (req, res, next) =>
  roles.includes(req.user && req.user.role)
    ? next()
    : res.status(403).json({ error: 'Forbidden for your role' });

// ---- HELPERS ----
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const wrap = (fn) => (req, res) =>
  fn(req, res).catch((e) => {
    if (e instanceof HttpError) return res.status(e.status).json({ error: e.message });
    if (e.sqlState === '45000') return res.status(409).json({ error: e.sqlMessage });
    console.error(e);
    res.status(500).json({ error: 'Server error', detail: e.message });
  });

async function withTx(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const out = await fn(conn);
    await conn.commit();
    return out;
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

const WH = ['admin', 'warehouse_manager'];
const STAFF = ['admin', 'warehouse_manager', 'dispatcher', 'finance_officer', 'quality_inspector', 'collection_officer'];

// grade = latest verified grade, else initial grade
const GRADE_SQL = `COALESCE((SELECT qi.verified_grade FROM quality_inspection qi
  WHERE qi.lot_id = l.lot_id ORDER BY qi.inspected_at DESC, qi.inspection_id DESC LIMIT 1), l.initial_grade)`;
const EXPIRY_SQL = `DATE_ADD(l.harvest_date, INTERVAL l.shelf_life_days DAY)`;
const NOT_EXPIRED = `${EXPIRY_SQL} >= CURDATE()`;

// ===============================================================
// 1. WAREHOUSE
// ===============================================================

// List warehouses with used and available capacity
router.get('/warehouses', authenticate, allow(...STAFF), wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT w.warehouse_id, w.name, w.warehouse_type, w.capacity, d.district_name,
            COALESCE(SUM(s.quantity),0) AS used_qty,
            w.capacity - COALESCE(SUM(s.quantity),0) AS available_qty
       FROM warehouse w
       JOIN district d ON d.district_id = w.district_id
       LEFT JOIN stored_at s ON s.warehouse_id = w.warehouse_id
      GROUP BY w.warehouse_id, w.name, w.warehouse_type, w.capacity, d.district_name
      ORDER BY w.warehouse_id`);
  res.json(rows);
}));

// Create a warehouse
router.post('/warehouses', authenticate, allow(...WH), wrap(async (req, res) => {
  const { name, capacity, warehouse_type, district_id } = req.body;
  if (!name || !(capacity > 0) || !['regular', 'cold'].includes(warehouse_type) || !district_id)
    throw new HttpError(400, 'name, capacity (>0), warehouse_type (regular|cold), district_id required');
  const [r] = await pool.query(
    'INSERT INTO warehouse (name, capacity, warehouse_type, district_id) VALUES (?,?,?,?)',
    [name, capacity, warehouse_type, district_id]);
  res.status(201).json({ warehouse_id: r.insertId, message: 'Warehouse created' });
}));

// Stock inside one warehouse (oldest first)
router.get('/warehouses/:id/stock', authenticate, allow(...STAFF), wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT s.lot_id, c.crop_name, ${GRADE_SQL} AS grade, s.quantity,
            l.intake_date, ${EXPIRY_SQL} AS expiry_date, l.status
       FROM stored_at s
       JOIN lot l ON l.lot_id = s.lot_id
       JOIN crop c ON c.crop_id = l.crop_id
      WHERE s.warehouse_id = ? AND s.quantity > 0
      ORDER BY l.intake_date ASC, l.lot_id ASC`, [req.params.id]);
  res.json(rows);
}));

// ===============================================================
// 2. INVENTORY (FIFO)
// ===============================================================

// Available stock by crop and grade
router.get('/inventory/summary', authenticate, wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT crop_id, crop_name, grade, SUM(quantity) AS available_qty, COUNT(DISTINCT lot_id) AS lots
       FROM (
         SELECT l.lot_id, l.crop_id, c.crop_name, s.quantity, ${GRADE_SQL} AS grade
           FROM stored_at s JOIN lot l ON l.lot_id = s.lot_id JOIN crop c ON c.crop_id = l.crop_id
          WHERE l.status = 'approved' AND s.quantity > 0 AND ${NOT_EXPIRED}
       ) t
      GROUP BY crop_id, crop_name, grade
      ORDER BY crop_name, grade`);
  res.json(rows);
}));

// The FIFO queue: the order in which lots will be used
router.get('/inventory/fifo', authenticate, allow(...STAFF), wrap(async (req, res) => {
  const { crop_id, grade } = req.query;
  if (!crop_id) throw new HttpError(400, 'crop_id required (grade optional)');
  const [rows] = await pool.query(
    `SELECT * FROM (
        SELECT s.lot_id, s.warehouse_id, s.quantity, l.intake_date, ${GRADE_SQL} AS grade
          FROM stored_at s JOIN lot l ON l.lot_id = s.lot_id
         WHERE l.crop_id = ? AND l.status = 'approved' AND s.quantity > 0 AND ${NOT_EXPIRED}
     ) t
      WHERE (? IS NULL OR grade = ?)
      ORDER BY intake_date ASC, lot_id ASC, warehouse_id ASC`,
    [crop_id, grade || null, grade || null]);
  res.json(rows);
}));

// ===============================================================
// 3. ORDERS
// ===============================================================

async function addHistory(conn, orderId, userId, oldStatus, newStatus, remarks) {
  const [[r]] = await conn.query(
    'SELECT COALESCE(MAX(history_seq_no),0) + 1 AS n FROM order_status_history WHERE order_id = ?', [orderId]);
  await conn.query(
    `INSERT INTO order_status_history (order_id, history_seq_no, changed_by, old_status, new_status, remarks)
     VALUES (?,?,?,?,?,?)`, [orderId, r.n, userId, oldStatus, newStatus, remarks || null]);
}

// FIFO allocation: take from the oldest lots first
async function allocateFifo(conn, orderId, seq, cropId, grade, qty) {
  const [lots] = await conn.query(
    `SELECT s.lot_id, s.warehouse_id, s.quantity
       FROM stored_at s JOIN lot l ON l.lot_id = s.lot_id
      WHERE l.crop_id = ? AND l.status = 'approved' AND s.quantity > 0
        AND ${NOT_EXPIRED} AND ${GRADE_SQL} = ?
      ORDER BY l.intake_date ASC, l.lot_id ASC, s.warehouse_id ASC
      FOR UPDATE`, [cropId, grade]);

  let remaining = Number(qty);
  const touched = new Set();
  for (const r of lots) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, Number(r.quantity));
    await conn.query('UPDATE stored_at SET quantity = quantity - ? WHERE lot_id = ? AND warehouse_id = ?',
      [take, r.lot_id, r.warehouse_id]);
    await conn.query(
      `INSERT INTO lot_allocation (order_id, item_seq_no, lot_id, warehouse_id, allocated_qty)
       VALUES (?,?,?,?,?)`, [orderId, seq, r.lot_id, r.warehouse_id, take]);
    touched.add(r.lot_id);
    remaining = Math.round((remaining - take) * 100) / 100;
  }
  if (remaining > 0)
    throw new HttpError(409, `Not enough stock for crop ${cropId} grade ${grade}. Short by ${remaining} kg`);

  if (touched.size)
    await conn.query(
      `UPDATE lot l SET l.status = 'depleted'
        WHERE l.lot_id IN (?) AND (SELECT COALESCE(SUM(quantity),0) FROM stored_at WHERE lot_id = l.lot_id) = 0`,
      [[...touched]]);
}

// Place an order (wholesaler)
// Body: { "district_id": 2, "items": [ { "crop_id": 1, "requested_grade": "A", "quantity": 1200 } ] }
router.post('/orders', authenticate, allow('wholesaler'), wrap(async (req, res) => {
  const { district_id, items } = req.body;
  if (!district_id || !Array.isArray(items) || items.length === 0)
    throw new HttpError(400, 'district_id and a non-empty items array are required');
  for (const it of items) {
    if (!it.crop_id || !['A', 'B', 'C'].includes(it.requested_grade) || !(Number(it.quantity) > 0))
      throw new HttpError(400, 'Each item needs crop_id, requested_grade (A|B|C), quantity (>0)');
  }

  const result = await withTx(async (conn) => {
    const [[w]] = await conn.query(
      'SELECT wholesaler_id, credit_limit FROM wholesaler WHERE user_id = ? FOR UPDATE', [uid(req)]);
    if (!w) throw new HttpError(403, 'No wholesaler profile linked to this user');

    // price ceiling check
    let total = 0;
    const priced = [];
    for (const it of items) {
      const [[rule]] = await conn.query(
        `SELECT ceiling_price FROM price_rule
          WHERE crop_id = ? AND district_id = ? AND effective_from <= CURDATE()
            AND (effective_to IS NULL OR effective_to >= CURDATE())
          ORDER BY effective_from DESC LIMIT 1`, [it.crop_id, district_id]);
      if (!rule) throw new HttpError(400, `No active price rule for crop ${it.crop_id} in district ${district_id}`);
      const ceiling = Number(rule.ceiling_price);
      const price = it.unit_price !== undefined ? Number(it.unit_price) : ceiling;
      if (!(price > 0)) throw new HttpError(400, 'unit_price must be > 0');
      if (price > ceiling) throw new HttpError(400, `unit_price ${price} is above ceiling ${ceiling}`);
      total += price * Number(it.quantity);
      priced.push({ ...it, unit_price: price });
    }

    // credit limit check
    const [[o]] = await conn.query(
      `SELECT COALESCE(SUM(oi.quantity * oi.unit_price),0) AS outstanding
         FROM orders o JOIN order_item oi ON oi.order_id = o.order_id
        WHERE o.wholesaler_id = ? AND o.status NOT IN ('Settled','Expired')`, [w.wholesaler_id]);
    if (Number(o.outstanding) + total > Number(w.credit_limit))
      throw new HttpError(409, `Credit limit exceeded. Limit ${w.credit_limit}, outstanding ${o.outstanding}, this order ${total.toFixed(2)}`);

    const [ins] = await conn.query(
      `INSERT INTO orders (wholesaler_id, district_id, reserved_until)
       VALUES (?,?,DATE_ADD(NOW(), INTERVAL 24 HOUR))`, [w.wholesaler_id, district_id]);
    const orderId = ins.insertId;

    let seq = 1;
    for (const it of priced) {
      await conn.query(
        `INSERT INTO order_item (order_id, item_seq_no, crop_id, requested_grade, quantity, unit_price)
         VALUES (?,?,?,?,?,?)`, [orderId, seq, it.crop_id, it.requested_grade, it.quantity, it.unit_price]);
      await allocateFifo(conn, orderId, seq, it.crop_id, it.requested_grade, it.quantity);
      seq++;
    }
    await addHistory(conn, orderId, uid(req), null, 'Placed', 'Order placed, stock reserved (FIFO)');
    return { order_id: orderId, total_amount: Number(total.toFixed(2)) };
  });

  res.status(201).json({ ...result, status: 'Placed' });
}));

// List orders (wholesaler sees only their own)
router.get('/orders', authenticate, wrap(async (req, res) => {
  const params = [];
  let where = 'WHERE 1=1';
  if (req.user.role === 'wholesaler') { where += ' AND w.user_id = ?'; params.push(uid(req)); }
  else if (!STAFF.includes(req.user.role)) throw new HttpError(403, 'Forbidden for your role');
  if (req.query.status) { where += ' AND o.status = ?'; params.push(req.query.status); }
  const [rows] = await pool.query(
    `SELECT o.order_id, o.status, o.order_date, d.district_name, w.business_name,
            COALESCE(SUM(oi.quantity * oi.unit_price),0) AS total_amount
       FROM orders o
       JOIN wholesaler w ON w.wholesaler_id = o.wholesaler_id
       JOIN district d ON d.district_id = o.district_id
       LEFT JOIN order_item oi ON oi.order_id = o.order_id
       ${where}
      GROUP BY o.order_id, o.status, o.order_date, d.district_name, w.business_name
      ORDER BY o.order_id DESC`, params);
  res.json(rows);
}));

// Order details: items, FIFO allocations, status history
router.get('/orders/:id', authenticate, wrap(async (req, res) => {
  const [[order]] = await pool.query(
    `SELECT o.*, w.user_id AS wholesaler_user, w.business_name
       FROM orders o JOIN wholesaler w ON w.wholesaler_id = o.wholesaler_id WHERE o.order_id = ?`, [req.params.id]);
  if (!order) throw new HttpError(404, 'Order not found');
  if (req.user.role === 'wholesaler' && order.wholesaler_user !== uid(req)) throw new HttpError(403, 'Not your order');
  if (req.user.role !== 'wholesaler' && !STAFF.includes(req.user.role)) throw new HttpError(403, 'Forbidden for your role');

  const [items] = await pool.query(
    `SELECT oi.*, c.crop_name FROM order_item oi JOIN crop c ON c.crop_id = oi.crop_id
      WHERE oi.order_id = ? ORDER BY oi.item_seq_no`, [req.params.id]);
  const [allocations] = await pool.query(
    `SELECT la.item_seq_no, la.lot_id, la.warehouse_id, la.allocated_qty, l.intake_date
       FROM lot_allocation la JOIN lot l ON l.lot_id = la.lot_id
      WHERE la.order_id = ? ORDER BY la.item_seq_no, l.intake_date, la.lot_id`, [req.params.id]);
  const [history] = await pool.query(
    'SELECT * FROM order_status_history WHERE order_id = ? ORDER BY history_seq_no', [req.params.id]);
  res.json({ order, items, allocations, history });
}));

// Status flow and who may do each step
const FLOW = {
  Placed:       { next: 'Graded',     roles: ['admin', 'quality_inspector', 'warehouse_manager'] },
  Graded:       { next: 'Loaded',     roles: ['admin', 'warehouse_manager', 'dispatcher'] },
  Loaded:       { next: 'In Transit', roles: ['admin', 'dispatcher'] },
  'In Transit': { next: 'Delivered',  roles: ['admin', 'dispatcher'] },
  Delivered:    { next: 'Settled',    roles: ['admin', 'finance_officer'] },
};

router.put('/orders/:id/status', authenticate, allow(...STAFF), wrap(async (req, res) => {
  const { status, remarks } = req.body;
  await withTx(async (conn) => {
    const [[o]] = await conn.query('SELECT * FROM orders WHERE order_id = ? FOR UPDATE', [req.params.id]);
    if (!o) throw new HttpError(404, 'Order not found');
    const step = FLOW[o.status];
    if (!step) throw new HttpError(409, `Order is ${o.status}; no further change allowed`);
    if (status !== step.next) throw new HttpError(409, `From ${o.status} the only next status is ${step.next}`);
    if (!step.roles.includes(req.user.role)) throw new HttpError(403, `Role ${req.user.role} cannot move order to ${status}`);
    await conn.query('UPDATE orders SET status = ? WHERE order_id = ?', [status, o.order_id]);
    await addHistory(conn, o.order_id, uid(req), o.status, status, remarks);
  });
  res.json({ message: `Order moved to ${status}` });
}));

// Cancel (Placed or Graded only): stock goes back to the warehouse
router.post('/orders/:id/cancel', authenticate, wrap(async (req, res) => {
  await withTx(async (conn) => {
    const [[o]] = await conn.query(
      `SELECT o.*, w.user_id AS wholesaler_user FROM orders o
         JOIN wholesaler w ON w.wholesaler_id = o.wholesaler_id WHERE o.order_id = ? FOR UPDATE`, [req.params.id]);
    if (!o) throw new HttpError(404, 'Order not found');
    const isOwner = req.user.role === 'wholesaler' && o.wholesaler_user === uid(req);
    if (!isOwner && !WH.includes(req.user.role)) throw new HttpError(403, 'Not allowed to cancel this order');
    if (!['Placed', 'Graded'].includes(o.status)) throw new HttpError(409, `Cannot cancel an order that is ${o.status}`);

    const [allocs] = await conn.query(
      'SELECT lot_id, warehouse_id, allocated_qty FROM lot_allocation WHERE order_id = ?', [o.order_id]);
    for (const a of allocs) {
      await conn.query('UPDATE stored_at SET quantity = quantity + ? WHERE lot_id = ? AND warehouse_id = ?',
        [a.allocated_qty, a.lot_id, a.warehouse_id]);
      await conn.query("UPDATE lot SET status = 'approved' WHERE lot_id = ? AND status = 'depleted'", [a.lot_id]);
    }
    await conn.query("UPDATE orders SET status = 'Expired', reserved_until = NULL WHERE order_id = ?", [o.order_id]);
    await addHistory(conn, o.order_id, uid(req), o.status, 'Expired', 'Cancelled');
  });
  res.json({ message: 'Order cancelled and stock released' });
}));

module.exports = router;

module.exports = router;
