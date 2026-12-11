const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../db');
const { verifyToken, requireRole } = require('../middleware');

const VALID_ROLES = [
    'admin',
    'collection_officer',
    'quality_inspector',
    'subsidy_dealer',
    'warehouse_manager',
    'logistics_officer',
    'wholesaler'
];

// 1. Register User (Admin only)
router.post('/register', verifyToken, requireRole('admin'), async (req, res) => {
    const { username, password, role, full_name, email } = req.body;

    if (!username || !password || !role) {
        return res.status(400).json({ error: 'username, password, and role are required' });
    }
    if (String(password).length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters long' });
    }
    if (!VALID_ROLES.includes(role)) {
        return res.status(400).json({ error: `Invalid role. Allowed roles: ${VALID_ROLES.join(', ')}` });
    }

    try {
        const hashedPassword = await bcrypt.hash(password, 10);
        const [result] = await db.execute(
            'INSERT INTO app_user (username, password_hash, role, full_name, email) VALUES (?, ?, ?, ?, ?)',
            [username.trim(), hashedPassword, role, full_name || null, email || null]
        );
        res.status(201).json({ message: 'User created successfully', user_id: result.insertId });
    } catch (err) {
        res.status(400).json({ error: err.sqlMessage || err.message });
    }
});

// 2. Login (Generic 401 to prevent user enumeration)
router.post('/login', async (req, res) => {
    const { username, password } = req.body;

    if (!username || !password) {
        return res.status(400).json({ error: 'Username and password are required' });
    }

    try {
        const [rows] = await db.execute('SELECT * FROM app_user WHERE username = ?', [username.trim()]);
        if (rows.length === 0) {
            return res.status(401).json({ error: 'Invalid credentials' });
        }

        const user = rows[0];
        if (user.is_active === 0) {
            return res.status(403).json({ error: 'Account is deactivated. Contact admin.' });
        }

        const isMatch = await bcrypt.compare(password, user.password_hash);
        if (!isMatch) {
            return res.status(401).json({ error: 'Invalid credentials' });
        }

        const token = jwt.sign(
            { user_id: user.user_id, username: user.username, role: user.role },
            process.env.JWT_SECRET,
            { expiresIn: '24h' }
        );

        res.json({
            message: 'Login successful',
            token,
            user: {
                user_id: user.user_id,
                username: user.username,
                role: user.role,
                full_name: user.full_name
            }
        });
    } catch (err) {
        res.status(500).json({ error: err.sqlMessage || err.message });
    }
});

// 3. List all users (Admin only)
router.get('/users', verifyToken, requireRole('admin'), async (req, res) => {
    try {
        const [rows] = await db.execute(
            'SELECT user_id, username, role, full_name, email, is_active, created_at FROM app_user ORDER BY user_id DESC'
        );
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.sqlMessage || err.message });
    }
});

// 4. Update user details / role / password (Admin only)
router.patch('/users/:id', verifyToken, requireRole('admin'), async (req, res) => {
    const { id } = req.params;
    const { role, full_name, email, password } = req.body;

    if (role && !VALID_ROLES.includes(role)) {
        return res.status(400).json({ error: `Invalid role. Allowed roles: ${VALID_ROLES.join(', ')}` });
    }
    if (password && String(password).length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters long' });
    }

    try {
        const updates = [];
        const params = [];

        if (role !== undefined) {
            updates.push('role = ?');
            params.push(role);
        }
        if (full_name !== undefined) {
            updates.push('full_name = ?');
            params.push(full_name);
        }
        if (email !== undefined) {
            updates.push('email = ?');
            params.push(email);
        }
        if (password !== undefined) {
            const hashedPassword = await bcrypt.hash(password, 10);
            updates.push('password_hash = ?');
            params.push(hashedPassword);
        }

        if (updates.length === 0) {
            return res.status(400).json({ error: 'No fields provided to update' });
        }

        params.push(id);
        const [result] = await db.execute(
            `UPDATE app_user SET ${updates.join(', ')} WHERE user_id = ?`,
            params
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ error: 'User not found' });
        }

        res.json({ message: 'User updated successfully' });
    } catch (err) {
        res.status(400).json({ error: err.sqlMessage || err.message });
    }
});

// 5. Deactivate user (Admin only)
router.patch('/users/:id/deactivate', verifyToken, requireRole('admin'), async (req, res) => {
    const { id } = req.params;
    if (Number(id) === req.user.user_id) {
        return res.status(400).json({ error: 'You cannot deactivate your own admin account' });
    }

    try {
        const [result] = await db.execute(
            'UPDATE app_user SET is_active = 0 WHERE user_id = ?',
            [id]
        );
        if (result.affectedRows === 0) {
            return res.status(404).json({ error: 'User not found' });
        }
        res.json({ message: 'User deactivated successfully' });
    } catch (err) {
        res.status(400).json({ error: err.sqlMessage || err.message });
    }
});

// 6. Logout (Client clears JWT token)
router.post('/logout', verifyToken, (req, res) => {
    res.json({ message: 'Logged out successfully. Please discard the token on client.' });
});

module.exports = router;
