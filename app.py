import os
from flask import Flask, jsonify
from flask_cors import CORS
from dotenv import load_dotenv

load_dotenv()

from routes.auth import auth_bp
from routes.master import master_bp
from routes.member2 import member2_bp

app = Flask(__name__)
CORS(app)

@app.route("/", methods=["GET"])
def home():
    return jsonify({"message": "KrishiLink Backend API (Python Flask) is running!"})

app.register_blueprint(auth_bp, url_prefix="/api/auth")
app.register_blueprint(master_bp, url_prefix="/api/master")
app.register_blueprint(member2_bp, url_prefix="/api/warehouse-orders")

if __name__ == "__main__":
    port = int(os.getenv("PORT", 5000))
    print(f"KrishiLink Server running on http://localhost:{port}")
    app.run(host="0.0.0.0", port=port, debug=True)