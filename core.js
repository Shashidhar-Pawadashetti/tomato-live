export const uuid = () => crypto.randomUUID()
export const json = (data,status=200) => Response.json(data,{status,headers:{'Cache-Control':'no-store'}})
export function check(ok, status=400, message='Invalid request') {
  if (!ok) throw Object.assign(new Error(message),{status})
}
export function string(value, max=128) {
  check(typeof value==='string' && value.trim().length && value.length<=max)
  return value.trim()
}
export function point(p) {
  check(Number.isFinite(p?.lat) && Math.abs(p.lat)<=90 && Number.isFinite(p.lng) && Math.abs(p.lng)<=180,400,'Invalid latitude or longitude')
  return {lat:p.lat,lng:p.lng}
}
export const sql = (db, query, ...args) => db.prepare(query).bind(...args)
export const one = (db, query, ...args) => sql(db,query,...args).first()
export const many = async (db, query, ...args) => (await sql(db,query,...args).all()).results
export const nowSQL = "CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)"
export async function limit(db,key,max) {
  const minute = Math.floor(Date.now()/60000)
  const row = await one(db,`INSERT INTO limits(key,window,hits) VALUES (?,?,1)
    ON CONFLICT(key) DO UPDATE SET hits=CASE WHEN window=excluded.window THEN hits+1 ELSE 1 END,
    window=excluded.window RETURNING hits`,key,minute)
  check(row.hits<=max,429,'Rate limit exceeded. Retry next minute.')
}
