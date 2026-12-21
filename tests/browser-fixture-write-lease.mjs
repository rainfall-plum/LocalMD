// Independent browser contexts can outlive the previous fixture's edit lease.
// Wait for the editor or explicitly take over only this disposable document.
export async function fixtureWriteLease(page,frame,ready=frame.locator('.vditor-wysiwyg > .vditor-reset[contenteditable=true]:visible')){
  const claim=frame.getByRole('button',{name:'接管编辑',exact:true})
  const state=await Promise.race([ready.waitFor().then(()=>'edit'),claim.waitFor().then(()=>'claim')])
  if(state==='claim'){
    await claim.click()
    await page.getByRole('dialog',{name:'接管编辑权'}).getByRole('button',{name:'确认接管',exact:true}).click()
    await ready.waitFor()
  }
}
