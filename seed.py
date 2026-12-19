import bcrypt
from db import get_conn

def seed():
    try:
        hashed = bcrypt.hashpw(b"admin123", bcrypt.gensalt(rounds=10)).decode("utf-8")
        conn = get_conn()
        cur = conn.cursor()
        cur.execute(
            """INSERT IGNORE INTO app_user (full_name, username, email, password_hash, role, account_status)
               VALUES ('System Super Admin', 'superadmin', 'superadmin@krishilink.com', %s, 'admin', 'active')""",
            (hashed,),
        )
        conn.commit()
        cur.close()
        conn.close()
        print("Seed completed: superadmin (pass: admin123) ready!")
    except Exception as err:
        print(f"Seed failed: {err}")

if __name__ == "__main__":
    seed()
