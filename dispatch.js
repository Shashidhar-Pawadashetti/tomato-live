import {one,many,sql,uuid,nowSQL as clock,check} from './core.js'

// A READY row is itself the job. Its deadline is also its next visibility time.
// Selecting a candidate and reserving a slot share a single SQLite write.
const reserve = `WITH candidate AS MATERIALIZED (
 SELECT a.id, ((a.lat-o.lat)*(a.lat-o.lat)+(a.lng-o.lng)*(a.lng-o.lng)*?1) AS d2
 FROM orders o JOIN actors a ON a.zone=o.zone AND a.role='rider'
 WHERE o.id=?2 AND a.seen>${clock}-60000
 AND a.lat BETWEEN o.lat-0.091 AND o.lat+0.091
 AND a.lng BETWEEN o.lng-?3 AND o.lng+?3
 AND d2<=?4
 AND (SELECT count(*) FROM orders x WHERE x.rider=a.id AND x.status IN ('READY','PICKED_UP'))
   + (SELECT count(*) FROM orders y WHERE y.offered=a.id AND y.due>${clock}) < a.capacity
 ORDER BY CASE WHEN a.id=o.offered THEN 1 ELSE 0 END,d2,a.id LIMIT 1
)
UPDATE orders SET offered=(SELECT id FROM candidate),
 offer=CASE WHEN EXISTS(SELECT 1 FROM candidate) THEN ?5 ELSE NULL END,
 due=${clock}+CASE WHEN EXISTS(SELECT 1 FROM candidate) THEN 30000 ELSE 1000 END,
 attempts=attempts+1
WHERE id=?2 AND status='READY' AND rider IS NULL AND due<=${clock}`

export async function dispatch(db,zone) {
  const jobs=await many(db,`SELECT id,lat,attempts FROM orders
    WHERE zone=? AND status='READY' AND rider IS NULL AND due<=${clock}
    ORDER BY due,updated LIMIT 24`,zone)
  if(!jobs.length) return
  await db.batch(jobs.map(job=>{
    const cos=Math.max(0.001,Math.cos(job.lat*Math.PI/180))
    // Expand from 5 to 10 km when supply is scarce.
    const radius=(job.attempts>=3 || jobs.length>=12 ? 10 : 5)/111.195
    return sql(db,reserve,cos*cos,job.id,radius/cos,radius*radius,uuid())
  }))
}

export function wake(ctx,db,zone) {
  // Defer work to a background task. Never await the queue in the HTTP handler.
  ctx.waitUntil(new Promise(resolve=>setTimeout(resolve,1))
    .then(()=>dispatch(db,zone)).catch(e=>console.error('dispatch retry pending',e.message)))
}
export async function offers(db,id) {
  return {offers:await many(db,`SELECT offer AS offer_id,id AS order_id,due AS expires_at
    FROM orders WHERE offered=? AND due>${clock} AND status='READY' AND rider IS NULL
    AND EXISTS(SELECT 1 FROM actors WHERE id=? AND seen>${clock}-60000) ORDER BY due`,id,id)}
}
export async function accept(db,id,offer) {
  const row=await one(db,`UPDATE orders SET rider=?1,offered=NULL,offer=NULL,due=0,updated=${clock}
    WHERE offer=?2 AND offered=?1 AND rider IS NULL AND status='READY' AND due>${clock}
    AND EXISTS(SELECT 1 FROM actors a WHERE a.id=?1 AND a.seen>${clock}-60000
      AND a.capacity>(SELECT count(*) FROM orders x WHERE x.rider=?1 AND x.status IN ('READY','PICKED_UP')))
    RETURNING *`,id,offer)
  check(row,409,'Offer expired, unavailable or at capacity')
  return row
}
