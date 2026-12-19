import os
from functools import wraps
import jwt
from flask import request, jsonify, g
from db import get_conn

JWT_SECRET = os.getenv("JWT_SECRET", "krishilink_secret_key_2026")

def verify_token(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        auth_header = request.headers.get("Authorization", "")
        parts = auth_header.split(" ")
        token = parts[1] if len(parts) == 2 and parts[0].lower() == "bearer" else None
        if not token:
            return jsonify({"error": "Access denied. Please login first."}), 401
        try:
            decoded = jwt.decode(token, JWT_SECRET, algorithms=["HS256"])
            conn = get_conn()
            cur = conn.cursor(dictionary=True)
            cur.execute("SELECT user_id, role, account_status FROM app_user WHERE user_id = %s", (decoded["user_id"],))
            user = cur.fetchone()
            cur.close()
            conn.close()
            if not user or user["account_status"] != "active":
                return jsonify({"error": "Account is inactive or suspended."}), 403
            g.user = user
        except Exception:
            return jsonify({"error": "Invalid or expired token."}), 403
        return f(*args, **kwargs)
    return decorated

def require_role(*allowed_roles):
    def decorator(f):
        @wraps(f)
        def decorated(*args, **kwargs):
            user = getattr(g, "user", None)
            if not user or user["role"] not in allowed_roles:
                role = user["role"] if user else None
                return jsonify({"error": f"Forbidden: Role '{role}' cannot perform this action."}), 403
            return f(*args, **kwargs)
        return decorated
    return decorator
