const express = require('express');
const router = express.Router();
const db = require('../db');
const { verifyToken, requireRole } = require('../middleware');

router.post('/farmers', verifyToken, requireRole('collection_officer'), async (req, res) => {
    const { name, phone, NID, land_area, subsidy_card_no, upazila, district_id } = req.body;
    try {
        const [result] = await db.execute(
            'INSERT INTO farmer (name, phone, NID, land_area, subsidy_card_no, upazila, district_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [name, phone, NID, land_area, subsidy_card_no, upazila, district_id]
        );
        res.status(201).json({ message: 'Farmer registered', farmer_id: result.insertId });
    } catch (err) {
        res.status(400).json({ error: err.sqlMessage || err.message });
    }
});

router.post('/subsidy/quota', verifyToken, requireRole('admin'), async (req, res) => {
    const { farmer_id, season, input_type, allocated_qty } = req.body;
    try {
        const [result] = await db.execute(
            'INSERT INTO subsidy_quota (farmer_id, season, input_type, allocated_qty) VALUES (?, ?, ?, ?)',
            [farmer_id, season, input_type, allocated_qty]
        );
        res.status(201).json({ message: 'Quota created', quota_id: result.insertId });
    } catch (err) {
        res.status(400).json({ error: err.sqlMessage || err.message });
    }
});

router.post('/subsidy/issue', verifyToken, requireRole('subsidy_dealer'), async (req, res) => {
    const { farmer_id, quota_id, issue_no, issue_date, quantity } = req.body;
    try {
        await db.execute(
            'INSERT INTO subsidy_issue (farmer_id, quota_id, issue_no, issue_date, quantity, issued_by) VALUES (?, ?, ?, ?, ?, ?)',
            [farmer_id, quota_id, issue_no, issue_date, quantity, req.user.user_id]
        );
        res.status(201).json({ message: 'Subsidy issued successfully' });
    } catch (err) {
        res.status(400).json({ error: err.sqlMessage || err.message });
    }
});

router.post('/lots/intake', verifyToken, requireRole('collection_officer'), async (req, res) => {
    const { farmer_id, crop_id, harvest_date, initial_qty, unit_price, warehouse_id } = req.body;
    const conn = await db.getConnection();

    try {
        await conn.beginTransaction();

        const [whRows] = await conn.execute(
            'SELECT total_capacity FROM warehouse WHERE warehouse_id = ? FOR UPDATE',
            [warehouse_id]
        );
        if (whRows.length === 0) throw new Error('Warehouse not found');

        const [stockRows] = await conn.execute(
            'SELECT COALESCE(SUM(current_qty), 0) AS used_capacity FROM stored_at WHERE warehouse_id = ?',
            [warehouse_id]
        );

        const remainingCapacity = Number(whRows[0].total_capacity) - Number(stockRows[0].used_capacity);
        if (Number(initial_qty) > remainingCapacity) {
            throw new Error(`Warehouse capacity exceeded. Remaining space: ${remainingCapacity}`);
        }

        const [lotResult] = await conn.execute(
            `INSERT INTO lot (farmer_id, crop_id, harvest_date, initial_qty, available_qty, unit_price, status, created_by)
             VALUES (?, ?, ?, ?, ?, ?, 'Pending_Inspection', ?)`,
            [farmer_id, crop_id, harvest_date, initial_qty, initial_qty, unit_price, req.user.user_id]
        );
        const lot_id = lotResult.insertId;

        await conn.execute(
            'INSERT INTO stored_at (lot_id, warehouse_id, current_qty, stored_date) VALUES (?, ?, ?, NOW())',
            [lot_id, warehouse_id, initial_qty]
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

router.post('/lots/:lot_id/inspect', verifyToken, requireRole('quality_inspector'), async (req, res) => {
    const { lot_id } = req.params;
    const { grade, moisture_level, defect_rate, result, remarks } = req.body;
    const conn = await db.getConnection();

    try {
        await conn.beginTransaction();

        await conn.execute(
            `INSERT INTO quality_inspection (lot_id, inspected_by, inspection_date, grade, moisture_level, defect_rate, result, remarks)
             VALUES (?, ?, NOW(), ?, ?, ?, ?, ?)`,
            [lot_id, req.user.user_id, grade, moisture_level, defect_rate, result, remarks]
        );

        const newStatus = result === 'Fail' ? 'Rejected' : 'Approved';
        await conn.execute(
            'UPDATE lot SET status = ?, grade = ? WHERE lot_id = ?',
            [newStatus, grade, lot_id]
        );

        await conn.commit();
        res.json({ message: `Inspection recorded. Lot status updated to ${newStatus}` });
    } catch (err) {
        await conn.rollback();
        res.status(400).json({ error: err.sqlMessage || err.message });
    } finally {
        conn.release();
    }
});

router.post('/warehouses/:warehouse_id/temperature', verifyToken, requireRole('warehouse_manager', 'quality_inspector'), async (req, res) => {
    const { warehouse_id } = req.params;
    const { recorded_temp } = req.body;
    const is_flagged = Number(recorded_temp) > 8.0 ? 1 : 0;

    try {
        await db.execute(
            'INSERT INTO temperature_log (warehouse_id, recorded_temp, is_flagged, recorded_at, recorded_by) VALUES (?, ?, ?, NOW(), ?)',
            [warehouse_id, recorded_temp, is_flagged, req.user.user_id]
        );
        res.status(201).json({
            message: is_flagged ? 'ALERT: High temperature flagged!' : 'Temperature normal',
            is_flagged
        });
    } catch (err) {
        res.status(400).json({ error: err.sqlMessage || err.message });
    }
});

module.exports = router;
