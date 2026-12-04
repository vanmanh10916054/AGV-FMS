CREATE SEQUENCE IF NOT EXISTS agv_status_catalog_revision AS integer;
CREATE TABLE IF NOT EXISTS agv_status_catalogs (
  scope text NOT NULL,
  factory text NOT NULL DEFAULT '',
  vehicle text NOT NULL DEFAULT '',
  states jsonb NOT NULL CHECK (jsonb_typeof(states)='array'),
  revision integer NOT NULL DEFAULT nextval('agv_status_catalog_revision'),
  PRIMARY KEY (scope,factory,vehicle),
  CHECK ((scope IN ('default','global') AND factory='' AND vehicle='') OR
         (scope='factory' AND factory<>'' AND vehicle='') OR
         (scope='vehicle' AND factory<>'' AND vehicle<>''))
);

INSERT INTO agv_status_catalogs(scope,states)
SELECT scope,'[
  {"code":0,"name":"Dừng","color":"#94a3b8","icon":"pause","group":"idle","enabled":true},
  {"code":1,"name":"Đang chạy","color":"#22c55e","icon":"play","group":"busy","enabled":true},
  {"code":2,"name":"Đang dừng","color":"#eab308","icon":"pause","group":"busy","enabled":true},
  {"code":3,"name":"Dừng khẩn","color":"#ef4444","icon":"alert","group":"fault","enabled":true},
  {"code":4,"name":"Mất đường","color":"#f97316","icon":"alert","group":"fault","enabled":true},
  {"code":5,"name":"Vật cản","color":"#f97316","icon":"alert","group":"fault","enabled":true},
  {"code":6,"name":"Pin yếu","color":"#eab308","icon":"charge","group":"fault","enabled":true},
  {"code":7,"name":"Đang về","color":"#06b6d4","icon":"arrow","group":"busy","enabled":true},
  {"code":8,"name":"Đang sạc","color":"#3b82f6","icon":"charge","group":"charging","enabled":true},
  {"code":9,"name":"Nhả hàng","color":"#a855f7","icon":"layers","group":"busy","enabled":true}
]'::jsonb FROM (VALUES ('default'),('global')) AS scopes(scope)
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS agv_status_changes (
  id bigserial PRIMARY KEY,
  factory text NOT NULL,
  vehicle text NOT NULL,
  code integer NOT NULL CHECK (code BETWEEN 0 AND 65535),
  definition jsonb,
  observed_at timestamptz NOT NULL,
  FOREIGN KEY (factory,vehicle) REFERENCES vehicles(factory,id)
);
CREATE INDEX IF NOT EXISTS agv_status_changes_vehicle
  ON agv_status_changes(factory,vehicle,id DESC);
CREATE INDEX IF NOT EXISTS agv_status_changes_factory
  ON agv_status_changes(factory,id DESC);

CREATE TABLE IF NOT EXISTS agv_status_catalog_audit (
  id bigserial PRIMARY KEY,
  scope text NOT NULL,
  factory text NOT NULL,
  vehicle text NOT NULL,
  actor text NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  previous jsonb,
  current jsonb,
  operation text NOT NULL
);
