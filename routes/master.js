const express = require('express');
const router = express.Router();
const db = require('../db');
const { verifyToken, requireRole } = require('../middleware');


router.post('/districts', verifyToken, requireRole('admin'), async (req, res) => {
    const { district_name, division } = req.body;
    try {
        const [result] = await db.execute(
            'INSERT INTO district (district_name, division) VALUES (?, ?)',
            [district_name, division]
        );
        res.status(201).json({ message: 'District added', district_id: result.insertId });
    } catch (err) {
        res.status(400).json({ error: err.sqlMessage || err.message });
    }
});

router.get('/districts', verifyToken, async (req, res) => {
    try {
        const [rows] = await db.execute('SELECT * FROM district');
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.sqlMessage || err.message });
    }
});


router.post('/crops', verifyToken, requireRole('admin'), async (req, res) => {
    const { crop_name, category, requires_cold_chain, safe_min_c, safe_max_c } = req.body;
    try {
        const [result] = await db.execute(
            'INSERT INTO crop (crop_name, category, requires_cold_chain, safe_min_c, safe_max_c) VALUES (?, ?, ?, ?, ?)',
            [crop_name, category, requires_cold_chain ? 1 : 0, safe_min_c ?? null, safe_max_c ?? null]
        );
        res.status(201).json({ message: 'Crop added', crop_id: result.insertId });
    } catch (err) {
        res.status(400).json({ error: err.sqlMessage || err.message });
    }
});

router.get('/crops', verifyToken, async (req, res) => {
    try {
        const [rows] = await db.execute('SELECT * FROM crop');
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.sqlMessage || err.message });
    }
});


router.post('/warehouses', verifyToken, requireRole('admin'), async (req, res) => {
    const { name, capacity, warehouse_type, district_id } = req.body;
    try {
        const [result] = await db.execute(
            'INSERT INTO warehouse (name, capacity, warehouse_type, district_id) VALUES (?, ?, ?, ?)',
            [name, capacity, warehouse_type || 'regular', district_id]
        );
        res.status(201).json({ message: 'Warehouse added', warehouse_id: result.insertId });
    } catch (err) {
        res.status(400).json({ error: err.sqlMessage || err.message });
    }
});

router.get('/warehouses', verifyToken, async (req, res) => {
    try {
        const [rows] = await db.execute('SELECT * FROM warehouse');
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.sqlMessage || err.message });
    }
});

module.exports = router;
