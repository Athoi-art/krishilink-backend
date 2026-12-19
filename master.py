from flask import Blueprint, request, jsonify
from db import get_conn
from middleware import verify_token, require_role

master_bp = Blueprint("master", __name__)

@master_bp.route("/districts", methods=["GET"])
@verify_token
def get_districts():
    conn = get_conn()
    cur = conn.cursor(dictionary=True)
    cur.execute("SELECT * FROM district")
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify(rows)

@master_bp.route("/crops", methods=["GET"])
@verify_token
def get_crops():
    conn = get_conn()
    cur = conn.cursor(dictionary=True)
    cur.execute("SELECT * FROM crop")
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify(rows)

@master_bp.route("/warehouses", methods=["GET"])
@verify_token
def get_warehouses():
    conn = get_conn()
    cur = conn.cursor(dictionary=True)
    cur.execute("SELECT * FROM warehouse")
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify(rows)
