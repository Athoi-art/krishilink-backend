const express = require('express');
const cors = require('cors');
require('dotenv').config();

const authRoutes = require('./routes/auth');
const masterRoutes = require('./routes/master');
const member1Routes = require('./routes/member1');

const app = express();
app.use(cors());
app.use(express.json());

app.get('/', (req, res) => {
    res.json({ message: 'KrishiLink Backend API is running!' });
});

app.use('/api/auth', authRoutes);
app.use('/api/master', masterRoutes);
app.use('/api', member1Routes);

// Member 2 & Member 3 route placeholders:
app.use('/api/warehouse-orders', require('./routes/member2'));
app.use('/api/operations', require('./routes/member3'));

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`KrishiLink Server running on http://localhost:${PORT}`));
