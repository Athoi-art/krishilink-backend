const jwt = require('jsonwebtoken');
const db = require('./db');

const verifyToken = async (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
        return res.status(401).json({ error: 'Access denied. Please login first.' });
    }

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        const [rows] = await db.execute(
            'SELECT user_id, role, account_status FROM app_user WHERE user_id = ?',
            [decoded.user_id]
        );

        if (rows.length === 0 || rows[0].account_status !== 'active') {
            return res.status(403).json({ error: 'Account is inactive or suspended.' });
        }

        req.user = rows[0];
        next();
    } catch (err) {
        return res.status(403).json({ error: 'Invalid or expired token.' });
    }
};

const requireRole = (...allowedRoles) => {
    return (req, res, next) => {
        if (!req.user || !allowedRoles.includes(req.user.role)) {
            return res.status(403).json({
                error: `Forbidden: Role '${req.user?.role}' cannot perform this action.`
            });
        }
        next();
    };
};

module.exports = { verifyToken, requireRole };
