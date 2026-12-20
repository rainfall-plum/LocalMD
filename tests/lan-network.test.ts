import { describe, expect, it } from 'vitest'
import { chooseLanInterface, classifyPeer, isPrivateIPv4 } from '../src/lan-network'

const row=(address:string,netmask='255.255.255.0',internal=false)=>({
  family:'IPv4' as const,address,netmask,internal,mac:'00:00:00:00:00:00',cidr:address+'/24',
})
describe('Same-host identity is only a redirect; the visitor listener has no owner session authority',()=>{
  it('selects a single real private interface, not wildcard, VPN-only, public or loopback',()=>{
    const all={'VPN tunnel':[row('10.9.0.8')],'Ethernet':[row('192.168.56.10')],Public:[row('192.0.2.2')],Loopback:[row('127.0.0.1','255.0.0.0',true)]}
    expect(chooseLanInterface('auto',all)?.address).toBe('192.168.56.10')
    expect(chooseLanInterface('0.0.0.0',all)).toBeUndefined()
    expect(chooseLanInterface('192.0.2.2',all)).toBeUndefined()
    expect(chooseLanInterface('127.0.0.1',all)).toBeUndefined()
    expect(chooseLanInterface('auto',{'VPN tunnel':all['VPN tunnel']})).toBeUndefined()
    expect(chooseLanInterface('10.9.0.8',all)?.address).toBe('10.9.0.8')
  })
  it.each([
    ['::ffff:192.168.42.10','192.168.42.10','host'],
    ['10.3.2.9','192.168.42.10','host'], // own other interface, not an IP supplied by a header
    ['192.168.42.40','192.168.42.10','visitor'],
    ['192.168.43.40','192.168.42.10','denied'],
    ['192.0.2.5','192.168.42.10','denied'],
    ['192.168.42.10','192.0.2.5','denied'],
    [undefined,'192.168.42.10','denied'],
  ])('observed source %s and local destination %s → %s',(r,l,kind)=>{
    const nic={name:'Ethernet',address:'192.168.42.10',netmask:'255.255.255.0',localAddresses:['192.168.42.10','10.3.2.9']}
    expect(classifyPeer(r,l,nic)).toBe(kind)
  })
  it.each([['10.0.0.2',true],['172.16.0.2',true],['172.31.8.2',true],['172.32.0.2',false],['169.254.2.3',false],['192.168.42.2',true],['192.0.2.5',false],['::1',false]])('private IPv4 %s → %s',(ip,expected)=>{
    expect(isPrivateIPv4(String(ip))).toBe(expected)
  })
})
