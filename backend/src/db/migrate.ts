/** Apply pending SQL migrations from ./drizzle. Usage: npm run db:migrate */
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db, pool } from './client.js';

await migrate(db, { migrationsFolder: 'drizzle' });
console.log('Migrations applied');
await pool.end();
