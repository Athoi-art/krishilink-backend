const express = require('express');
const router = express.Router();
const db = require('../db');
const { verifyToken, requireRole } = require('../middleware');

router.post('/districts', verifyToken, requireRole('admin'), async (req, res) => {
    const { name, division } = req.body;
    try {
        const [result] = await db.execute('INSERT INTO district (name, division) VALUES (?, ?)', [name, division]);
        res.status(201).json({ message: 'District added', district_id: result.insertId });
    } catch (err) {
        res.status(400).json({ error: err.sqlMessage || err.message });
    }
});

router.get('/districts', verifyToken, async (req, res) => {
    const [rows] = await db.execute('SELECT * FROM district');
    res.json(rows);
});

router.post('/crops', verifyToken, requireRole('admin'), async (req, res) => {
    const { name, category, is_cold_storage, shelf_life_days } = req.body;
    try {
        const [result] = await db.execute(
            'INSERT INTO crop_variety (name, category, is_cold_storage, shelf_life_days) VALUES (?, ?, ?, ?)',
            [name, category, is_cold_storage || 0, shelf_life_days]
        );
        res.status(201).json({ message: 'Crop variety added', crop_id: result.insertId });
    } catch (err) {
        res.status(400).json({ error: err.sqlMessage || err.message });
    }
});

router.get('/crops', verifyToken, async (req, res) => {
    const [rows] = await db.execute('SELECT * FROM crop_variety');
    res.json(rows);
});

router.post('/warehouses', verifyToken, requireRole('admin'), async (req, res) => {
    const { name, location, district_id, total_capacity, is_cold_storage } = req.body;
    try {
        const [result] = await db.execute(
            'INSERT INTO warehouse (name, location, district_id, total_capacity, is_cold_storage) VALUES (?, ?, ?, ?, ?)',
            [name, location, district_id, total_capacity, is_cold_storage || 0]
        );
        res.status(201).json({ message: 'Warehouse added', warehouse_id: result.insertId });
    } catch (err) {
        res.status(400).json({ error: err.sqlMessage || err.message });
    }
});

router.get('/warehouses', verifyToken, async (req, res) => {
    const [rows] = await db.execute('SELECT * FROM warehouse');
    res.json(rows);
});

module.exports = router;
