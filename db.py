import os
import mysql.connector
from mysql.connector import pooling
from dotenv import load_dotenv

load_dotenv()

pool = None
try:
    pool = pooling.MySQLConnectionPool(
        pool_name="krishilink_pool",
        pool_size=10,
        host=os.getenv("DB_HOST", "127.0.0.1").strip(),
        user=os.getenv("DB_USER", "root").strip(),
        password=os.getenv("DB_PASSWORD", ""),
        database=os.getenv("DB_NAME", "krishilink").strip(),
        port=int(os.getenv("DB_PORT", 3306)),
        autocommit=True,
    )
    conn = pool.get_connection()
    print("Connected to XAMPP MySQL (krishilink) successfully!")
    conn.close()
except mysql.connector.Error as err:
    print(f"Database connection failed: {err}")

def get_conn():
    if pool is None:
        raise RuntimeError("Database pool is not initialized")
    return pool.get_connection()
