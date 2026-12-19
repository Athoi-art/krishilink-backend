from flask import Blueprint, request, jsonify
from db import get_conn
from middleware import verify_token, require_role

member1_bp = Blueprint("member1", __name__)

@member1_bp.route("/farmers", methods=["POST"])
@verify_token
@require_role("collection_officer", "admin")
def add_farmer():
    data = request.get_json() or {}
    name = data.get("name")
    phone = data.get("phone")
    nid = data.get("NID")
    land_area = data.get("land_area")
    subsidy_card_no = data.get("subsidy_card_no")
    upazila = data.get("upazila")
    district_id = data.get("district_id")

    if not all([name, phone, nid, upazila, district_id]) or land_area is None:
        return jsonify({"error": "name, phone, NID, land_area, upazila, and district_id are required"}), 400
    if float(land_area) <= 0:
        return jsonify({"error": "land_area must be greater than 0"}), 400

    conn = None
    try:
        conn = get_conn()
        cur = conn.cursor()
        cur.execute(
            """INSERT INTO farmer (name, phone, NID, land_area, subsidy_card_no, upazila, district_id)
               VALUES (%s, %s, %s, %s, %s, %s, %s)""",
            (name.strip(), phone.strip(), str(nid).strip(), land_area, subsidy_card_no, upazila.strip(), district_id),
        )
        farmer_id = cur.lastrowid
        cur.close()
        return jsonify({"message": "Farmer registered", "farmer_id": farmer_id}), 201
    except Exception as err:
        return jsonify({"error": str(err)}), 400
    finally:
        if conn:
            conn.close()

@member1_bp.route("/farmers", methods=["GET"])
@verify_token
def get_farmers():
    conn = None
    try:
        conn = get_conn()
        cur = conn.cursor(dictionary=True)
        cur.execute(
            """SELECT f.*, d.district_name, d.division
               FROM farmer f
               LEFT JOIN district d ON d.district_id = f.district_id"""
        )
        rows = cur.fetchall()
        cur.close()
        return jsonify(rows)
    except Exception as err:
        return jsonify({"error": str(err)}), 500
    finally:
        if conn:
            conn.close()

@member1_bp.route("/farmers/<int:farmer_id>", methods=["GET"])
@verify_token
def get_farmer_by_id(farmer_id):
    conn = None
    try:
        conn = get_conn()
        cur = conn.cursor(dictionary=True)
        cur.execute("SELECT * FROM farmer WHERE farmer_id = %s", (farmer_id,))
        row = cur.fetchone()
        cur.close()
        if not row:
            return jsonify({"error": "Farmer not found"}), 404
        return jsonify(row)
    except Exception as err:
        return jsonify({"error": str(err)}), 500
    finally:
        if conn:
            conn.close()
