const express = require('express');
const router = express.Router();
const db = require('../db');
const { verifyToken, requireRole } = require('../middleware');

// ==========================================
// 1. FARMER & WHOLESALER PROFILES
// ==========================================
router.post('/farmers', verifyToken, requireRole('collection_officer', 'admin'), async (req, res) => {
    const { name, phone, NID, land_area, subsidy_card_no, upazila, district_id } = req.body;

    if (!name || !phone || !NID || !district_id) {
        return res.status(400).json({ error: 'name, phone, NID, and district_id are required' });
    }
    if (land_area !== undefined && Number(land_area) < 0) {
        return res.status(400).json({ error: 'land_area cannot be negative' });
    }

    try {
        const [result] = await db.execute(
            'INSERT INTO farmer (name, phone, NID, land_area, subsidy_card_no, upazila, district_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [name.trim(), phone.trim(), NID.trim(), land_area || 0, subsidy_card_no || null, upazila || null, district_id]
        );
        res.status(201).json({ message: 'Farmer registered', farmer_id: result.insertId });
    } catch (err) {
        res.status(400).json({ error: err.sqlMessage || err.message });
    }
});

router.get('/farmers', verifyToken, async (req, res) => {
    try {
        const [rows] = await db.execute(
            `SELECT f.*, d.district_name, d.division
               FROM farmer f
               LEFT JOIN district d ON d.district_id = f.district_id`
        );
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.sqlMessage || err.message });
    }
});

router.get('/farmers/:id', verifyToken, async (req, res) => {
    try {
        const [rows] = await db.execute('SELECT * FROM farmer WHERE farmer_id = ?', [req.params.id]);
        if (rows.length === 0) return res.status(404).json({ error: 'Farmer not found' });
        res.json(rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.sqlMessage || err.message });
    }
});

// Fixed Wholesaler profile matching exact DB columns (user_id, name, phone, business_name, credit_limit)
router.post('/wholesalers', verifyToken, requireRole('admin'), async (req, res) => {
    const { user_id, name, phone, business_name, credit_limit } = req.body;

    if (!user_id || !name || !phone || !business_name) {
        return res.status(400).json({ error: 'user_id, name, phone, and business_name are required' });
    }
    if (credit_limit !== undefined && Number(credit_limit) < 0) {
        return res.status(400).json({ error: 'credit_limit cannot be negative' });
    }

    try {
        const [result] = await db.execute(
            'INSERT INTO wholesaler (user_id, name, phone, business_name, credit_limit) VALUES (?, ?, ?, ?, ?)',
            [user_id, name.trim(), phone.trim(), business_name.trim(), credit_limit || 0]
        );
        res.status(201).json({ message: 'Wholesaler profile created', wholesaler_id: result.insertId });
    } catch (err) {
        res.status(400).json({ error: err.sqlMessage || err.message });
    }
});

// ==========================================
// 2. SUBSIDY QUOTA & ISSUE (Weak Entities)
// ==========================================
router.post('/subsidy/quota', verifyToken, requireRole('admin'), async (req, res) => {
    const { farmer_id, item_type, quota_quantity, season } = req.body;

    if (!farmer_id || !item_type || !quota_quantity || !season) {
        return res.status(400).json({ error: 'farmer_id, item_type, quota_quantity, and season are required' });
    }
    if (Number(quota_quantity) <= 0) {
        return res.status(400).json({ error: 'quota_quantity must be greater than 0' });
    }

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        const [[r]] = await conn.execute(
            'SELECT COALESCE(MAX(quota_id), 0) + 1 AS next_id FROM subsidy_quota WHERE farmer_id = ? FOR UPDATE',
            [farmer_id]
        );

        await conn.execute(
            'INSERT INTO subsidy_quota (farmer_id, quota_id, item_type, quota_quantity, season) VALUES (?, ?, ?, ?, ?)',
            [farmer_id, r.next_id, item_type.trim(), quota_quantity, season.trim()]
        );

        await conn.commit();
        res.status(201).json({ message: 'Quota created', farmer_id, quota_id: r.next_id });
    } catch (err) {
        await conn.rollback();
        res.status(400).json({ error: err.sqlMessage || err.message });
    } finally {
        conn.release();
    }
});

router.post('/subsidy/issue', verifyToken, requireRole('subsidy_dealer'), async (req, res) => {
    const { farmer_id, quota_id, issue_date, quantity } = req.body;

    if (!farmer_id || !quota_id || !quantity) {
        return res.status(400).json({ error: 'farmer_id, quota_id, and quantity are required' });
    }
    if (Number(quantity) <= 0) {
        return res.status(400).json({ error: 'quantity must be greater than 0' });
    }

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        const [[r]] = await conn.execute(
            'SELECT COALESCE(MAX(issue_no), 0) + 1 AS next_no FROM subsidy_issue WHERE farmer_id = ? AND quota_id = ? FOR UPDATE',
            [farmer_id, quota_id]
        );

        // DB trigger `trg_subsidy_quota` automatically blocks if quota exceeded
        await conn.execute(
            'INSERT INTO subsidy_issue (farmer_id, quota_id, issue_no, issue_date, quantity, issued_by) VALUES (?, ?, ?, COALESCE(?, CURDATE()), ?, ?)',
            [farmer_id, quota_id, r.next_no, issue_date || null, quantity, req.user.user_id]
        );

        await conn.commit();
        res.status(201).json({ message: 'Subsidy issued successfully', issue_no: r.next_no });
    } catch (err) {
        await conn.rollback();
        res.status(400).json({ error: err.sqlMessage || err.message });
    } finally {
        conn.release();
    }
});

router.get('/subsidy/remaining/:farmer_id', verifyToken, async (req, res) => {
    try {
        const [rows] = await db.execute('SELECT * FROM v_remaining_quota WHERE farmer_id = ?', [req.params.farmer_id]);
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.sqlMessage || err.message });
    }
});

router.get('/subsidy/history/:farmer_id', verifyToken, async (req, res) => {
    try {
        const [rows] = await db.execute(
            `SELECT si.*, sq.item_type, sq.season
               FROM subsidy_issue si
               JOIN subsidy_quota sq ON sq.farmer_id = si.farmer_id AND sq.quota_id = si.quota_id
              WHERE si.farmer_id = ?
              ORDER BY si.issue_date DESC`,
            [req.params.farmer_id]
        );
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.sqlMessage || err.message });
    }
});

// ==========================================
// 3. CROP INTAKE & LOT CREATION
// ==========================================
router.post('/lots/intake', verifyToken, requireRole('collection_officer'), async (req, res) => {
    const {
        farmer_id,
        crop_id,
        warehouse_id,
        weight_kg,
        harvest_date,
        shelf_life_days,
        initial_grade,
        initial_moisture_pct
    } = req.body;

    if (!farmer_id || !crop_id || !warehouse_id || !weight_kg || !harvest_date || !shelf_life_days || !initial_grade || initial_moisture_pct === undefined) {
        return res.status(400).json({
            error: 'farmer_id, crop_id, warehouse_id, weight_kg, harvest_date, shelf_life_days, initial_grade, and initial_moisture_pct are required'
        });
    }
    if (Number(weight_kg) <= 0 || Number(shelf_life_days) <= 0) {
        return res.status(400).json({ error: 'weight_kg and shelf_life_days must be greater than 0' });
    }
    if (Number(initial_moisture_pct) < 0 || Number(initial_moisture_pct) > 100) {
        return res.status(400).json({ error: 'initial_moisture_pct must be between 0 and 100' });
    }

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        // Cold-chain validation check
        const [[chk]] = await conn.execute(
            `SELECT c.requires_cold_chain, w.warehouse_type
               FROM crop c
               JOIN warehouse w ON w.warehouse_id = ?
              WHERE c.crop_id = ?`,
            [warehouse_id, crop_id]
        );
        if (!chk) throw new Error('Crop or warehouse not found');
        if (chk.requires_cold_chain && chk.warehouse_type !== 'cold') {
            throw new Error('Cold-chain violation: This crop requires a cold storage warehouse');
        }

        const [lotResult] = await conn.execute(
            `INSERT INTO lot (
                farmer_id, crop_id, recorded_by, intake_warehouse_id,
                weight_kg, harvest_date, intake_date, shelf_life_days,
                initial_grade, initial_moisture_pct
             ) VALUES (?, ?, ?, ?, ?, ?, CURDATE(), ?, ?, ?)`,
            [
                farmer_id,
                crop_id,
                req.user.user_id,
                warehouse_id,
                weight_kg,
                harvest_date,
                shelf_life_days,
                initial_grade,
                initial_moisture_pct
            ]
        );
        const lot_id = lotResult.insertId;

        // DB trigger `trg_capacity` automatically enforces warehouse capacity limit
        await conn.execute(
            'INSERT INTO stored_at (lot_id, warehouse_id, quantity) VALUES (?, ?, ?)',
            [lot_id, warehouse_id, weight_kg]
        );

        await conn.commit();
        res.status(201).json({ message: 'Lot intake & storage recorded atomically', lot_id });
    } catch (err) {
        await conn.rollback();
        res.status(400).json({ error: err.sqlMessage || err.message });
    } finally {
        conn.release();
    }
});

router.get('/lots', verifyToken, async (req, res) => {
    try {
        const [rows] = await db.execute(
            `SELECT l.*, c.crop_name, f.name AS farmer_name, w.name AS intake_warehouse_name
               FROM lot l
               JOIN crop c ON c.crop_id = l.crop_id
               JOIN farmer f ON f.farmer_id = l.farmer_id
               JOIN warehouse w ON w.warehouse_id = l.intake_warehouse_id
              ORDER BY l.lot_id DESC`
        );
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.sqlMessage || err.message });
    }
});

router.get('/lots/:id', verifyToken, async (req, res) => {
    try {
        const [rows] = await db.execute(
            `SELECT l.*, c.crop_name, f.name AS farmer_name
               FROM lot l
               JOIN crop c ON c.crop_id = l.crop_id
               JOIN farmer f ON f.farmer_id = l.farmer_id
              WHERE l.lot_id = ?`,
            [req.params.id]
        );
        if (rows.length === 0) return res.status(404).json({ error: 'Lot not found' });
        res.json(rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.sqlMessage || err.message });
    }
});

// ==========================================
// 4. QUALITY INSPECTION
// ==========================================
router.post('/lots/:lot_id/inspect', verifyToken, requireRole('quality_inspector'), async (req, res) => {
    const { lot_id } = req.params;
    const { verified_grade, verified_moisture_pct, is_approved, is_spoiled } = req.body;

    if (!verified_grade || verified_moisture_pct === undefined || is_approved === undefined) {
        return res.status(400).json({ error: 'verified_grade, verified_moisture_pct, and is_approved are required' });
    }
    if (Number(verified_moisture_pct) < 0 || Number(verified_moisture_pct) > 100) {
        return res.status(400).json({ error: 'verified_moisture_pct must be between 0 and 100' });
    }

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        const newStatus = is_spoiled ? 'spoiled' : (is_approved ? 'approved' : 'rejected');

        const [u] = await conn.execute(
            "UPDATE lot SET status = ? WHERE lot_id = ? AND status = 'received'",
            [newStatus, lot_id]
        );
        if (u.affectedRows === 0) {
            throw new Error('Lot not found or already inspected');
        }

        await conn.execute(
            `INSERT INTO quality_inspection (lot_id, inspected_by, verified_grade, verified_moisture_pct, is_approved)
             VALUES (?, ?, ?, ?, ?)`,
            [lot_id, req.user.user_id, verified_grade, verified_moisture_pct, is_approved ? 1 : 0]
        );

        await conn.commit();
        res.json({ message: `Inspection recorded. Lot status updated to '${newStatus}'` });
    } catch (err) {
        await conn.rollback();
        res.status(400).json({ error: err.sqlMessage || err.message });
    } finally {
        conn.release();
    }
});

// ==========================================
// 5. COLD-CHAIN TEMPERATURE MONITORING (Warehouse & Trips)
// ==========================================
router.post('/warehouses/:warehouse_id/temperature', verifyToken, requireRole('warehouse_manager', 'quality_inspector'), async (req, res) => {
    const { warehouse_id } = req.params;
    const { temp_c } = req.body;

    if (temp_c === undefined || isNaN(Number(temp_c))) {
        return res.status(400).json({ error: 'Valid numeric temp_c is required' });
    }

    try {
        await db.execute(
            'INSERT INTO temperature_reading (warehouse_id, temp_c) VALUES (?, ?)',
            [warehouse_id, temp_c]
        );

        const [flaggedCrops] = await db.execute(
            `SELECT DISTINCT c.crop_name, c.safe_min_c, c.safe_max_c
               FROM stored_at s
               JOIN lot l ON l.lot_id = s.lot_id
               JOIN crop c ON c.crop_id = l.crop_id
              WHERE s.warehouse_id = ?
                AND s.quantity > 0
                AND c.requires_cold_chain = 1
                AND (? < c.safe_min_c OR ? > c.safe_max_c)`,
            [warehouse_id, temp_c, temp_c]
        );

        const is_flagged = flaggedCrops.length > 0;
        res.status(201).json({
            message: is_flagged ? 'ALERT: Temperature outside safe range for stored crops!' : 'Temperature normal',
            is_flagged,
            affected_crops: flaggedCrops
        });
    } catch (err) {
        res.status(400).json({ error: err.sqlMessage || err.message });
    }
});

router.get('/warehouses/:warehouse_id/temperature', verifyToken, async (req, res) => {
    try {
        const [rows] = await db.execute(
            'SELECT * FROM temperature_reading WHERE warehouse_id = ? ORDER BY reading_id DESC LIMIT 50',
            [req.params.warehouse_id]
        );
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.sqlMessage || err.message });
    }
});

// Trip / Refrigerated Truck Temperature Monitoring
router.post('/trips/:trip_id/temperature', verifyToken, requireRole('logistics_officer', 'quality_inspector', 'warehouse_manager'), async (req, res) => {
    const { trip_id } = req.params;
    const { temp_c } = req.body;

    if (temp_c === undefined || isNaN(Number(temp_c))) {
        return res.status(400).json({ error: 'Valid numeric temp_c is required' });
    }

    try {
        await db.execute(
            'INSERT INTO temperature_reading (trip_id, temp_c) VALUES (?, ?)',
            [trip_id, temp_c]
        );

        // Check crops carried in orders linked to this trip
        const [flaggedCrops] = await db.execute(
            `SELECT DISTINCT c.crop_name, c.safe_min_c, c.safe_max_c
               FROM trip t
               JOIN customer_order o ON o.trip_id = t.trip_id
               JOIN order_item oi ON oi.order_id = o.order_id
               JOIN crop c ON c.crop_id = oi.crop_id
              WHERE t.trip_id = ?
                AND c.requires_cold_chain = 1
                AND (? < c.safe_min_c OR ? > c.safe_max_c)`,
            [trip_id, temp_c, temp_c]
        );

        const is_flagged = flaggedCrops.length > 0;
        res.status(201).json({
            message: is_flagged ? 'ALERT: Trip temperature outside safe range!' : 'Trip temperature normal',
            is_flagged,
            affected_crops: flaggedCrops
        });
    } catch (err) {
        res.status(400).json({ error: err.sqlMessage || err.message });
    }
});

router.get('/trips/:trip_id/temperature', verifyToken, async (req, res) => {
    try {
        const [rows] = await db.execute(
            'SELECT * FROM temperature_reading WHERE trip_id = ? ORDER BY reading_id DESC LIMIT 50',
            [req.params.trip_id]
        );
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.sqlMessage || err.message });
    }
});

module.exports = router;
