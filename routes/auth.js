const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../db');
const { verifyToken, requireRole } = require('../middleware');

router.post('/register', verifyToken, requireRole('admin'), async (req, res) => {
    const { full_name, username, email, password, role } = req.body;
    try {
        const hashedPassword = await bcrypt.hash(password, 10);
        const [result] = await db.execute(
            'INSERT INTO app_user (full_name, username, email, password_hash, role) VALUES (?, ?, ?, ?, ?)',
            [full_name, username, email, hashedPassword, role]
        );
        res.status(201).json({ message: 'User created by admin', user_id: result.insertId });
    } catch (err) {
        res.status(400).json({ error: err.sqlMessage || err.message });
    }
});

router.post('/login', async (req, res) => {
    const { username, password } = req.body;
    try {
        const [rows] = await db.execute('SELECT * FROM app_user WHERE username = ?', [username]);
        if (rows.length === 0) return res.status(404).json({ error: 'User not found' });

        const user = rows[0];
        if (user.account_status !== 'active') {
            return res.status(403).json({ error: 'Account is inactive' });
        }

        const isMatch = await bcrypt.compare(password, user.password_hash);
        if (!isMatch) return res.status(401).json({ error: 'Invalid password' });

        const token = jwt.sign(
            { user_id: user.user_id, role: user.role },
            process.env.JWT_SECRET,
            { expiresIn: '12h' }
        );
        res.json({
            message: 'Login successful',
            token,
            user: { user_id: user.user_id, full_name: user.full_name, role: user.role }
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
