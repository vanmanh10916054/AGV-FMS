import {transaction} from '../store.js';
import {actions} from '../../web/programming/model.js';
import {createRfidTables,syncPublishedRfids} from './rfid-store.js';

export async function seedFactoryProgramming(client,factory) {
  await client.query(`INSERT INTO action_library(factory_id,code,name,icon,color,description)
    SELECT $1,code,name,icon,color,description FROM jsonb_to_recordset($2) AS
      a(code integer,name text,icon text,color text,description text) ON CONFLICT DO NOTHING`,
    [factory,JSON.stringify(Object.entries(actions).map(([code,data])=>({code:Number(code),...data})))]);
}

export async function migrateProgramming(db) {
  await transaction(db,async client=>{
    await createRfidTables(client);
    await client.query(`CREATE TABLE IF NOT EXISTS action_library(
      factory_id text NOT NULL REFERENCES factories(code),code integer NOT NULL CHECK(code BETWEEN 1 AND 14),
      name text NOT NULL,icon text NOT NULL,color text NOT NULL,description text NOT NULL,PRIMARY KEY(factory_id,code)
    )`);
    const updated=await client.query('INSERT INTO schema_migrations(version) VALUES(5) ON CONFLICT DO NOTHING RETURNING version');
    if(!updated.rowCount) return;
    const {rows}=await client.query('SELECT factory,body FROM layouts');
    for(const row of rows) {
      await seedFactoryProgramming(client,row.factory);
      await syncPublishedRfids(client,row.factory,row.body);
    }
  });
}
