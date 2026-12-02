const trigger=document.getElementById('openShortcutHelp');
const dialog=document.getElementById('shortcutHelpDialog');

trigger.addEventListener('click',()=>{if(!dialog.open)dialog.showModal();});
// Let the native dialog handle Escape without also changing the canvas view.
dialog.addEventListener('keydown',event=>{if(event.key==='Escape')event.stopPropagation();});
dialog.addEventListener('click',event=>{
  if(event.target!==dialog)return;
  const bounds=dialog.getBoundingClientRect();
  if(event.clientX<bounds.left||event.clientX>bounds.right||event.clientY<bounds.top||event.clientY>bounds.bottom)dialog.close();
});
dialog.addEventListener('close',()=>trigger.focus({preventScroll:true}));
