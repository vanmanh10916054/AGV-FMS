import {watch} from 'node:fs';
import {fileURLToPath} from 'node:url';

export function registerDevelopment(app,active) {
  let watcher,timer;
  const clients=new Set();
  app.get('/dev-client.js',(req,res)=>res.type('js').set('Cache-Control','no-store').send(active?
    "const dev=new EventSource('/__dev/events'); dev.addEventListener('reload',()=>location.reload());":''));
  if(active) {
    app.get('/__dev/events',(req,res)=>{
      res.set({'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive'});
      res.flushHeaders();res.write(': connected\n\n');
      clients.add(res);
      res.on('close',()=>clients.delete(res));
    });
    watcher=watch(fileURLToPath(new URL('../web',import.meta.url)),{recursive:true},()=>{
      clearTimeout(timer);
      timer=setTimeout(()=>{
        for(const client of clients) client.write('event: reload\ndata: {}\n\n');
      },120);
    });
    watcher.on('error',()=>console.error('Dev reload: không thể theo dõi thay đổi frontend.'));
  }
  return ()=>{
    clearTimeout(timer);watcher?.close();
    for(const client of clients) client.end();
  };
}
