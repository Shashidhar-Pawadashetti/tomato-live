// Local adapter with the same SQL statements and transaction boundaries as D1.
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {createServer} from 'node:http'
import {Readable} from 'node:stream'
import {randomBytes} from 'node:crypto'
import api from './index.js'
import {dispatch} from './dispatch.js'

export function database(path=':memory:'){
  const sqlite=new DatabaseSync(path)
  sqlite.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;')
  if(!sqlite.prepare("SELECT name FROM sqlite_master WHERE name='orders'").get())
    sqlite.exec(readFileSync(new URL('./schema.sql',import.meta.url),'utf8'))
  return {
    sqlite,
    prepare(query){
      // Node's SQLite API treats numbered parameters as object keys.
      return {bind(...args){
        const params=[]
        const statement=sqlite.prepare(query.replace(/\?(\d+)/g,(_,i)=>{params.push(args[i-1]);return '?'}))
        const values=params.length?params:args
        return {first:async()=>statement.get(...values),all:async()=>({results:statement.all(...values)}),
          execute:()=>({results:statement.all(...values)})}
      }}
    },
    async batch(queries){
      sqlite.exec('BEGIN IMMEDIATE')
      try {
        const rows=queries.map(q=>q.execute())
        sqlite.exec('COMMIT')
        return rows
      } catch(e){sqlite.exec('ROLLBACK');throw e}
    }
  }
}

export function serve(env,port){
  const ctx={waitUntil(p){p.catch(console.error)}}
  const server=createServer(async(req,res)=>{
    const controller=new AbortController()
    res.on('close',()=>controller.abort())
    try{
      const request=new Request('http://localhost'+req.url,{method:req.method,headers:req.headers,
        body:['GET','HEAD'].includes(req.method)?undefined:Readable.toWeb(req),duplex:'half',signal:controller.signal})
      const response=await api.fetch(request,env,ctx)
      res.writeHead(response.status,Object.fromEntries(response.headers))
      if(response.body) Readable.fromWeb(response.body).pipe(res)
      else res.end()
    }catch(e){console.error(e);res.end()}
  })
  const timer=setInterval(async()=>{
    const zones=env.DB.sqlite.prepare("SELECT DISTINCT zone FROM orders WHERE status='READY' AND rider IS NULL AND due<=?").all(Date.now())
    for(const z of zones) await dispatch(env.DB,z.zone)
  },500)
  server.on('close',()=>clearInterval(timer))
  return server.listen(port)
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const port=Number(process.env.PORT||3000)
  serve({...process.env,JWT_SECRET:process.env.JWT_SECRET||randomBytes(32).toString('hex'),DB:database(process.env.DB_FILE||'tomato.sqlite')},port)
  console.log('Tomato Live listening at http://localhost:'+port+'/docs')
}
