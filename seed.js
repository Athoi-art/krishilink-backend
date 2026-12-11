const bcrypt = require('bcryptjs');
const db = require('./db');

async function seed() {
    try {
        const hashedPassword = await bcrypt.hash('admin123', 10);
        await db.execute(
            `INSERT IGNORE INTO app_user (full_name, username, email, password_hash, role, account_status)
             VALUES ('System Super Admin', 'superadmin', 'superadmin@krishilink.com', ?, 'admin', 'active')`,
            [hashedPassword]
        );
        console.log('Seed completed: superadmin (pass: admin123) ready!');
        process.exit(0);
    } catch (err) {
        console.error('Seed failed:', err.message);
        process.exit(1);
    }
}

seed();
