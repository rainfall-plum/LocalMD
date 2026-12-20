import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import { isIPv4 } from 'node:net'

export type LanInterface = {address:string; netmask:string; name:string; localAddresses?:readonly string[]}
function normalized(ip:string) { return ip.toLowerCase().replace(/^::ffff:/,'') }
function ipv4(ip:string){return ip.split('.').reduce((n,v)=>((n<<8)|Number(v))>>>0,0)}
export function isPrivateIPv4(ip:string){
  if(!isIPv4(ip))return false
  const [a,b]=ip.split('.').map(Number)
  return a===10||a===192&&b===168||a===172&&b>=16&&b<=31
}
export function chooseLanInterface(host='auto',all:NodeJS.Dict<NetworkInterfaceInfo[]>=networkInterfaces()):LanInterface|undefined{
  const candidates:LanInterface[]=[]
  const localAddresses=[...new Set(Object.values(all).flatMap(rows=>(rows??[]).filter(n=>n.family==='IPv4').map(n=>n.address)))].sort()
  for(const [name,addresses] of Object.entries(all)){
    for(const nic of addresses??[]){
      if(nic.family!=='IPv4'||nic.internal||!isPrivateIPv4(nic.address)||!isIPv4(nic.netmask))continue
      const mask=ipv4(nic.netmask),inv=(~mask)>>>0
      if(!mask||(inv&(inv+1))!==0)continue
      candidates.push({name,address:nic.address,netmask:nic.netmask,localAddresses})
    }
  }
  // Prefer a physical Wi-Fi / Ethernet interface over VM or tunnel interfaces.
  const virtual=(name:string)=>/virtual|vethernet|hyper-v|vmware|docker|wsl|vpn|tun(?:nel)?|loopback/i.test(name)?1:0
  candidates.sort((a,b)=>virtual(a.name)-virtual(b.name)||a.name.localeCompare(b.name)||ipv4(a.address)-ipv4(b.address))
  return host==='auto'?candidates.find(n=>!virtual(n.name)):candidates.find(n=>n.address===host)
}
export function classifyPeer(remote:string|undefined,local:string|undefined,nic:LanInterface):'host'|'visitor'|'denied'{
  const peer=normalized(remote??'')
  if(normalized(local??'')!==nic.address)return 'denied'
  if(peer===nic.address||nic.localAddresses?.includes(peer))return 'host'
  if(!isPrivateIPv4(peer))return 'denied'
  const mask=ipv4(nic.netmask)
  return (ipv4(nic.address)&mask)===(ipv4(peer)&mask)?'visitor':'denied'
}
