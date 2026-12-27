import {check,point,sql,uuid} from './core.js'
const encode = s => new TextEncoder().encode(s)
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')
const decode = s => Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')), c=>c.charCodeAt(0))
const part = obj => b64(encode(JSON.stringify(obj)))
const header = part({alg:'HS256',typ:'JWT'})
const key = secret => {
  check(secret?.length>=16,503,'Signing key unavailable')
  return crypto.subtle.importKey('raw',encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify'])
}
export async function token(secret,sub,role,zone) {
  const data = header+'.'+part({sub,role,zone,iss:'tomato',exp:Math.floor(Date.now()/1000)+86400})
  return data+'.'+b64(new Uint8Array(await crypto.subtle.sign('HMAC',await key(secret),encode(data))))
}
export async function authenticate(request,secret) {
  const match = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/i.exec(request.headers.get('Authorization')||'')
  check(match && match[1]===header,401,'Bearer token required')
  const k = await key(secret)
  try {
    const [,h,p,s]=match
    const ok=await crypto.subtle.verify('HMAC',k,decode(s),encode(h+'.'+p))
    if(ok){
      const a=JSON.parse(new TextDecoder().decode(decode(p)))
      if(a.iss==='tomato' && a.sub && a.exp>Date.now()/1000 && ['admin','rider','restaurant','customer'].includes(a.role)) return a
    }
  } catch {}
  check(false,401,'Invalid or expired token')
}
export async function verifyPayment(header,bytes,secret) {
  const m=/^t=(\d{10}),\s*v1=([0-9a-f]{64})$/i.exec(header||'')
  check(m && Math.abs(Date.now()/1000-Number(m[1]))<=300,401,'Invalid or stale signature')
  const prefix=encode(m[1]+'.')
  const signed=new Uint8Array(prefix.length+bytes.length)
  signed.set(prefix); signed.set(bytes,prefix.length)
  const signature=Uint8Array.from(m[2].match(/../g),s=>parseInt(s,16))
  check(await crypto.subtle.verify('HMAC',await key(secret),signature,signed),401,'Invalid signature')
}
export async function actors(env,b) {
  const p=point(b.near), zone=uuid(), capacity=b.rider_capacity??2
  check(Number.isInteger(capacity)&&capacity>=1&&capacity<=10)
  const result={riders:[],restaurants:[],customers:[]}, rows=[]
  for(const group of Object.keys(result)){
    const role=group.slice(0,-1), n=b[group]??0
    check(Number.isInteger(n)&&n>=0&&n<=500)
    for(let i=0;i<n;i++){
      const id=uuid(), rider=role==='rider'
      result[group].push({id,token:await token(env.JWT_SECRET,id,role,zone),...(rider?{capacity}:{})})
      rows.push([id,role,rider?capacity:0,p.lat,p.lng,rider?Date.now():0,zone])
    }
  }
  check(rows.length>0)
  // D1 limits bound parameters. Batch multi-row inserts under that ceiling.
  const batch=[]
  for(let i=0;i<rows.length;i+=14){
    const chunk=rows.slice(i,i+14)
    batch.push(sql(env.DB,'INSERT INTO actors(id,role,capacity,lat,lng,seen,zone) VALUES '+chunk.map(()=>'(?,?,?,?,?,?,?)').join(','),...chunk.flat()))
  }
  await env.DB.batch(batch)
  return result
}
