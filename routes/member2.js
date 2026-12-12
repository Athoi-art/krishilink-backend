const express = require('express');
const router = express.Router();
const db = require('../db');
const { verifyToken, requireRole } = require('../middleware');

INSERT INTO app_user (full_name, username, email, password_hash, role)
VALUES ('Test Wholesaler', 'wholesaler1', 'wholesaler1@test.com', 'HASH_PASTE_KORO', 'wholesaler');

INSERT INTO wholesaler (user_id, name, phone, business_name, credit_limit)
SELECT user_id, 'Test Wholesaler', '01700000000', 'Test Traders', 1000000
FROM app_user WHERE role='wholesaler' LIMIT 1;

INSERT INTO farmer (name, phone, NID, land_area, upazila, district_id)
VALUES ('Test Farmer','01711111111','1234567890',2.5,'Shibganj',1);

INSERT INTO price_rule (crop_id, district_id, ceiling_price, effective_from)
VALUES (1,2,60.00,'2026-01-01'), (2,2,40.00,'2026-01-01');

INSERT INTO lot (farmer_id,crop_id,recorded_by,intake_warehouse_id,weight_kg,harvest_date,intake_date,shelf_life_days,initial_grade,initial_moisture_pct,status) VALUES
((SELECT MAX(farmer_id) FROM farmer),1,(SELECT MIN(user_id) FROM app_user),1,1000,'2026-11-28','2026-12-01',365,'A',12,'approved'),
((SELECT MAX(farmer_id) FROM farmer),1,(SELECT MIN(user_id) FROM app_user),1, 500,'2026-12-02','2026-12-05',365,'A',12,'approved'),
((SELECT MAX(farmer_id) FROM farmer),1,(SELECT MIN(user_id) FROM app_user),1, 800,'2026-12-06','2026-12-09',365,'A',12,'approved');

INSERT INTO stored_at (lot_id, warehouse_id, quantity)
SELECT lot_id, intake_warehouse_id, weight_kg FROM lot
WHERE farmer_id = (SELECT MAX(farmer_id) FROM farmer);

module.exports = router;
