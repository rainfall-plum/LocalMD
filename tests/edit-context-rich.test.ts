import {describe,expect,it} from 'vitest'
import {editCapability,sourceSelection,type EditGuards,type EventOwner,type EditCapability} from '../editor/edit-context'

describe('read-only edit context contract',()=>{
  it.each<[EventOwner,EditGuards,boolean,boolean,EditCapability]>([
    ['editor',{},true,false,'editable'],
    ['editor',{readOnly:true},true,false,'readOnly'],
    ['editor',{},false,false,'readOnly'],
    ['editor',{blocked:true},true,false,'blocked'],
    ['editor',{reading:true},true,false,'reading'],
    ['editor',{loading:true},true,false,'loading'],
    ['editor',{composing:true},true,false,'composing'],
    ['editor',{composing:true,blocked:true},true,false,'composing'],
    ['editor',{},true,true,'protected'],
    ['preview',{},true,false,'protected'],
    ['nativeField',{blocked:true},false,false,'nativeField'],
    ['toolbar',{},true,false,'outside'],
    ['outside',{},false,false,'outside'],
  ])('keeps event owner and permission independent (%j %j %j %j)',(owner,guards,editable,protectedPoint,expected)=>{
    expect(editCapability(owner,guards,editable,protectedPoint)).toBe(expected)
  })
  it('keeps textarea coordinates and selection direction independent',()=>{
    const backward=sourceSelection(2,9,'backward')
    expect(backward).toEqual({kind:'source',anchor:9,focus:2,start:2,end:9,collapsed:false,direction:'backward'})
    expect(sourceSelection(2,9,'forward')).toMatchObject({anchor:2,focus:9,direction:'forward',collapsed:false})
    expect(sourceSelection(2,9,'none')).toMatchObject({anchor:2,focus:9,direction:'none',collapsed:false})
    expect(sourceSelection(9,9,'backward')).toMatchObject({anchor:9,focus:9,direction:'none',collapsed:true})
  })
})
