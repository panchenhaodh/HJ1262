import {isIPv4} from 'node:net';
import {check} from './experiment.mjs';

// The lab simulator is for a single trusted IPv4 /24. Never use proxy headers
// to infer the caller, including when Docker publishes a port on all interfaces.
export function allowLanRequest(remoteAddress,hostHeader,port,lanIP){
  if(!isIPv4(lanIP)||!/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(lanIP))return false;
  if(!Number.isInteger(port)||port<1||port>65535||hostHeader!==lanIP+':'+port)return false;
  if(typeof remoteAddress!=='string')return false;
  const source=remoteAddress.replace(/^::ffff:/i,'');
  if(!isIPv4(source))return false;
  const prefix=lanIP.slice(0,lanIP.lastIndexOf('.')+1);
  return source.startsWith(prefix)&&![source,lanIP].some(ip=>/\.(0|255)$/.test(ip));
}

// Keep every simulator role behind the same LAN check, including assets and SSE.
export function createLanGateway(lanIP,port){
  const origin='http://'+lanIP+':'+port;
  function authorized(req){
    return allowLanRequest(req.socket.remoteAddress,req.headers.host,port,lanIP)
      && (req.method!=='POST'||req.headers.origin===origin);
  }
  function redirect(res,to){
    res.writeHead(303,{Location:to});
    res.end();
  }
  async function enter(req,res,path){
    check(authorized(req),'仅限实验室内网同源访问',403);
    if(path==='/' && req.method==='GET')return redirect(res,'/admin/');
    if(path==='/favicon.ico'){res.writeHead(204);res.end();return;}
    const match=/^\/(admin|seat\/([1-6]))(\/.*)?$/.exec(path);
    check(match,'请使用判定师或工位入口',404);
    if(!match[3] && req.method==='GET')return redirect(res,'/'+match[1]+'/');
    const seat=Number(match[2]??0);
    res.setHeader('Referrer-Policy','same-origin');
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; style-src 'self' 'unsafe-inline'; "+
      (seat?"frame-ancestors 'self'; frame-src 'none'":"frame-ancestors 'none'; frame-src 'self'"));
    return {seat,path:match[3]??''};
  }
  return {enter,authorized};
}
