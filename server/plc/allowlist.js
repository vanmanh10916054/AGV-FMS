export async function migratePlcAllowlist(db) {
  await db.query(
    'CREATE TABLE IF NOT EXISTS plc_endpoint_grants ('+
    'factory text NOT NULL, vehicle text NOT NULL, ip inet NOT NULL, port integer NOT NULL CHECK(port BETWEEN 1 AND 65535),'+
    'enabled boolean NOT NULL, access text NOT NULL CHECK (access IN (\'read-only\',\'read-write\')),'+
    'updated_at timestamptz NOT NULL DEFAULT now(), updated_by text NOT NULL, PRIMARY KEY(factory,vehicle),'+
    'FOREIGN KEY(factory,vehicle) REFERENCES vehicles(factory,id));'+
    'CREATE TABLE IF NOT EXISTS plc_endpoint_audit ('+
    'id bigserial PRIMARY KEY, factory text NOT NULL REFERENCES factories(code), vehicle text NOT NULL, actor text NOT NULL,'+
    'changed_at timestamptz NOT NULL DEFAULT now(), previous jsonb, current jsonb NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS plc_endpoint_audit_factory ON plc_endpoint_audit(factory,id DESC)'
  );
}
export async function auditEndpointChange(db,factory,vehicle,actor,previous,current) {
  await db.query('INSERT INTO plc_endpoint_audit(factory,vehicle,actor,previous,current) VALUES($1,$2,$3,$4,$5)',
    [factory,vehicle,actor,previous??null,current]);
}

