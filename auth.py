import os
from datetime import datetime, timedelta, timezone
import bcrypt
import jwt
from flask import Blueprint, request, jsonify, g
from db import get_conn
from middleware import verify_token, require_role

auth_bp = Blueprint("auth", __name__)
JWT_SECRET = os.getenv("JWT_SECRET", "krishilink_secret_key_2026")
VALID_ROLES = [
    "admin", "collection_officer", "subsidy_dealer", "warehouse_manager",
    "wholesaler", "finance_officer", "quality_inspector", "dispatcher",
]

@auth_bp.route("/register", methods=["POST"])
@verify_token
@require_role("admin")
def register():
    data = request.get_json() or {}
    username, password, role = data.get("username"), data.get("password"), data.get("role")
    full_name, email = data.get("full_name"), data.get("email")
    if not all([username, password, role, full_name, email]):
        return jsonify({"error": "username, password, role, full_name, and email are required"}), 400
    if len(str(password)) < 6:
        return jsonify({"error": "Password must be at least 6 characters long"}), 400
    if role not in VALID_ROLES:
        return jsonify({"error": f"Invalid role. Allowed roles: {', '.join(VALID_ROLES)}"}), 400
    conn = None
    try:
        hashed = bcrypt.hashpw(str(password).encode("utf-8"), bcrypt.gensalt(rounds=10)).decode("utf-8")
        conn = get_conn()
        cur = conn.cursor()
        cur.execute(
            "INSERT INTO app_user (username, password_hash, role, full_name, email) VALUES (%s, %s, %s, %s, %s)",
            (username.strip(), hashed, role, full_name.strip(), email.strip()),
        )
        user_id = cur.lastrowid
        cur.close()
        return jsonify({"message": "User created successfully", "user_id": user_id}), 201
    except Exception as err:
        return jsonify({"error": str(err)}), 400
    finally:
        if conn: conn.close()

@auth_bp.route("/login", methods=["POST"])
def login():
    data = request.get_json() or {}
    username, password = data.get("username"), data.get("password")
    if not username or not password:
        return jsonify({"error": "Username and password are required"}), 400
    conn = None
    try:
        conn = get_conn()
        cur = conn.cursor(dictionary=True)
        cur.execute("SELECT * FROM app_user WHERE username = %s", (username.strip(),))
        user = cur.fetchone()
        cur.close()
        if not user:
            return jsonify({"error": "Invalid credentials"}), 401
        if user["account_status"] != "active":
            return jsonify({"error": "Account is inactive. Contact admin."}), 403
        if not bcrypt.checkpw(str(password).encode("utf-8"), str(user["password_hash"]).encode("utf-8")):
            return jsonify({"error": "Invalid credentials"}), 401
        token = jwt.encode({
            "user_id": user["user_id"], "username": user["username"],
            "role": user["role"], "exp": datetime.now(timezone.utc) + timedelta(hours=24),
        }, JWT_SECRET, algorithm="HS256")
        return jsonify({
            "message": "Login successful", "token": token,
            "user": {"user_id": user["user_id"], "username": user["username"], "role": user["role"], "full_name": user["full_name"]},
        })
    except Exception as err:
        return jsonify({"error": str(err)}), 500
    finally:
        if conn: conn.close()

@auth_bp.route("/users", methods=["GET"])
@verify_token
@require_role("admin")
def list_users():
    conn = None
    try:
        conn = get_conn()
        cur = conn.cursor(dictionary=True)
        cur.execute("SELECT user_id, username, role, full_name, email, account_status FROM app_user ORDER BY user_id DESC")
        rows = cur.fetchall()
        cur.close()
        return jsonify(rows)
    except Exception as err:
        return jsonify({"error": str(err)}), 500
    finally:
        if conn: conn.close()

@auth_bp.route("/users/<int:user_id>/deactivate", methods=["PATCH"])
@verify_token
@require_role("admin")
def deactivate_user(user_id):
    if user_id == g.user["user_id"]:
        return jsonify({"error": "You cannot deactivate your own admin account"}), 400
    conn = None
    try:
        conn = get_conn()
        cur = conn.cursor()
        cur.execute("UPDATE app_user SET account_status = 'inactive' WHERE user_id = %s", (user_id,))
        affected = cur.rowcount
        cur.close()
        if affected == 0:
            return jsonify({"error": "User not found"}), 404
        return jsonify({"message": "User deactivated successfully"})
    except Exception as err:
        return jsonify({"error": str(err)}), 400
    finally:
        if conn: conn.close()

@auth_bp.route("/logout", methods=["POST"])
@verify_token
def logout():
    return jsonify({"message": "Logged out successfully. Please discard the token on client."})
