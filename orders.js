import {check,one,point,string,uuid,nowSQL as clock} from './core.js'

function canonical(x){
  if(Array.isArray(x)) return x.map(canonical)
  if(x && typeof x==='object') return Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])]))
  return x
}
function amount(body) {
  let sum=0, priced=false
  if(body.items!==undefined){
    check(Array.isArray(body.items)&&body.items.length>0&&body.items.length<=100)
    for(const item of body.items){
      check(item && typeof item==='object' && !Array.isArray(item))
      const quantity=item.quantity??item.qty??1, price=item.unit_price??item.price??item.unit_price_paise
      check(Number.isInteger(quantity)&&quantity>0&&quantity<=1000)
      if(price!==undefined){
        check(Number.isFinite(price)&&price>=0)
        priced=true
        sum+=Math.round(price*100)*quantity
      }
    }
  }
  const total=body.total??body.amount??body.total_amount??sum/100
  check(Number.isFinite(total)&&total>0&&total<=1e9&&Math.abs(Math.round(total*100)-total*100)<0.0001,400,'A positive total or priced items are required')
  check(!priced||sum===Math.round(total*100),400,'Item prices do not match total')
  return total
}
export async function create(db,user,b,key) {
  check(user.role==='customer' && (!b.customer_id||b.customer_id===user.sub),403,'Customer required')
  const idem=string(key,200)
  const restaurant=string(b.restaurant_id??b.restaurantId)
  const total=amount(b), payload=JSON.stringify(canonical(b))
  const store=await one(db,"SELECT lat,lng FROM actors WHERE id=? AND role='restaurant' AND zone=?",restaurant,user.zone)
  check(store,404,'Unknown restaurant')
  const dest=point(b.delivery_location??b.dropoff??b.dropoff_location??b.delivery_address??b.destination??
    (b.delivery_lat!=null?{lat:b.delivery_lat,lng:b.delivery_lng}:store))
  const row=await one(db,`INSERT INTO orders(id,customer,restaurant,zone,idem,payload,total,status,lat,lng,drop_lat,drop_lng,created,updated)
    VALUES (?,?,?,?,?,?,?,'PLACED',?,?,?,?,${clock},${clock}) ON CONFLICT(customer,idem) DO NOTHING RETURNING *`,
    uuid(),user.sub,restaurant,user.zone,idem,payload,total,store.lat,store.lng,dest.lat,dest.lng)
  if(row) return [row,201]
  const previous=await one(db,'SELECT * FROM orders WHERE customer=? AND idem=?',user.sub,idem)
  check(previous?.payload===payload,409,'Idempotency key reused for different order')
  return [previous,200]
}
export async function payment(db,b) {
  check(b.type==='payment.succeeded' && Number.isFinite(b.data?.amount) && b.data.amount>0,400,'Invalid payment event')
  const id=string(b.id), order=string(b.data.order_id)
  const row=await one(db,`UPDATE OR IGNORE orders SET payment=?,updated=${clock}
    WHERE id=? AND total=? AND payment IS NULL AND status='PLACED' RETURNING *`,id,order,b.data.amount)
  check(row,409,'Duplicate payment, wrong amount or ineligible order')
  return {received:true,order_id:row.id,paid:true}
}

const selectOrder=`SELECT o.*,a.lat AS rlat,a.lng AS rlng,a.seen FROM orders o LEFT JOIN actors a ON a.id=o.rider`
export async function read(db,user,id) {
  const o=await one(db,selectOrder+' WHERE o.id=?',id)
  check(o,404,'Order not found')
  check(user.role==='admin'||o[user.role]===user.sub,403,'This order belongs to another account')
  return o
}
const transitions={
  ACCEPTED:['PLACED','restaurant'], READY:['ACCEPTED','restaurant'],
  PICKED_UP:['READY','rider'], DELIVERED:['PICKED_UP','rider']
}
export async function transition(db,user,id,status) {
  const current=await read(db,user,id)
  if(status==='CANCELLED'){
    check(['restaurant','admin','customer'].includes(user.role),403,'Cannot cancel as rider')
    check(['PLACED','ACCEPTED'].includes(current.status) ||
      (current.status==='READY'&&user.role!=='customer'&&!current.rider),409,'Cancellation window closed')
  } else {
    check(Object.hasOwn(transitions,status),409,'Unknown transition')
    const [from,role]=transitions[status]
    check(user.role===role||user.role==='admin',403,'Wrong role for transition')
    check(current.status===from,409,'Illegal transition')
    check(current.payment,409,'Successful payment required')
    check(role!=='rider'||current.rider,409,'Rider must accept first')
  }
  const result=await one(db,`UPDATE orders SET status=?,updated=${clock},offered=NULL,offer=NULL,due=0
    WHERE id=? AND status=? AND rider IS ? RETURNING *`,status,id,current.status,current.rider)
  check(result,409,'Concurrent status change')
  return result
}

function metres(a,b) {
  const rad=Math.PI/180
  const h=Math.sin((a.lat-b.lat)*rad/2)**2 + Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin((a.lng-b.lng)*rad/2)**2
  return 12742000*Math.asin(Math.min(1,Math.sqrt(h)))
}
export function view(o) {
  const terminal=['DELIVERED','CANCELLED'].includes(o.status)
  const location=!terminal && o.seen ? {lat:o.rlat,lng:o.rlng,updated_at:o.seen,online:Date.now()-o.seen<60000}:null
  const drop={lat:o.drop_lat,lng:o.drop_lng}
  const picked=o.status==='PICKED_UP'
  const distance=picked && location ? metres(location,drop) : metres(o,drop)+(location?metres(location,o):0)
  const buffer={PLACED:900,ACCEPTED:600,READY:120,PICKED_UP:0}[o.status]??0
  const eta=terminal?0:Math.max(1,Math.ceil(distance*1.25/6+buffer))
  return {id:o.id,status:o.status,total:o.total,paid:!!o.payment,customer_id:o.customer,restaurant_id:o.restaurant,
    rider_id:o.rider,delivery_location:drop,rider_location:location,eta_seconds:eta,eta_minutes:Math.ceil(eta/60),
    updated_at:o.updated,created_at:o.created}
}
