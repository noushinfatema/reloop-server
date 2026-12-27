import 'dotenv/config';
import app from './app.js';
import { connectDb, ensureIndexes } from './config/db.js';

const port = process.env.PORT || 8000;
await connectDb();
await ensureIndexes();
app.listen(port, () => console.log(`ReLoop API listening on :${port}`));
