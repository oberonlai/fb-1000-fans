/* Runs only on the user's own logged-in facebook.com tab. It reads what
   is already on screen (friends list, notifications, own posts), keeps a
   local draft, and downloads quick-import.json. Nothing is uploaded. */
export const QUICK_BOOKMARKLET_CODE = `(function(){
if(window.__fbQOpen){return;}
window.__fbQOpen=1;
var KEY="fb1000quick";
function blank(){return {kind:"fb1000-quick",version:1,scrapedAt:Date.now(),friends:[],events:[],posts:[]};}
function load(){try{var d=JSON.parse(localStorage.getItem(KEY)||"");if(!d||d.kind!=="fb1000-quick")return blank();d.friends=d.friends||[];d.events=d.events||[];d.posts=d.posts||[];return d;}catch(e){return blank();}}
function save(d){d.scrapedAt=Date.now();try{localStorage.setItem(KEY,JSON.stringify(d));}catch(e){}}
var SECTIONS={friends:1,groups:1,events:1,watch:1,marketplace:1,gaming:1,pages:1,bookmarks:1,help:1,settings:1,notifications:1,messages:1,photo:1,stories:1,reel:1,reels:1,video:1,videos:1,search:1,home:1,login:1,sharer:1,dialog:1,plugins:1,people:1,public:1,profile:1,me:1};
function keyOf(href){try{var u=new URL(href);if(!/(^|\\.)facebook\\.com$/.test(u.hostname))return null;var id=u.searchParams.get("id");if(u.pathname.indexOf("profile.php")>=0&&id)return "id:"+id;var seg=u.pathname.replace(/^\\/+|\\/+$/g,"");if(!seg||seg.indexOf("/")>=0||SECTIONS[seg.toLowerCase()])return null;return "u:"+seg.toLowerCase();}catch(e){return null;}}
function cleanUrl(href){try{var u=new URL(href);var id=u.searchParams.get("id");if(u.pathname.indexOf("profile.php")>=0&&id)return "https://www.facebook.com/profile.php?id="+id;return "https://www.facebook.com"+u.pathname.replace(/\\/+$/,"");}catch(e){return href;}}
function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}
function rel(text,now){var m;if(/剛剛|just now/i.test(text))return now;m=text.match(/(\\d+)\\s*(分鐘|分|min)/i);if(m)return now-Number(m[1])*60000;m=text.match(/(\\d+)\\s*(小時|hr|hour)/i);if(m)return now-Number(m[1])*3600000;m=text.match(/(\\d+)\\s*(天|日|day)/i);if(m)return now-Number(m[1])*86400000;m=text.match(/(\\d+)\\s*(週|周|week)/i);if(m)return now-Number(m[1])*604800000;if(/昨天|yesterday/i.test(text))return now-86400000;return now;}
function kindOf(text){if(/留言|comment|回覆|replied/i.test(text))return "comment";if(/讚|心情|like|react|傳達了/i.test(text))return "like";if(/好友|friend request|加你|became friends/i.test(text))return "friend";return null;}
function pageKind(){var p=location.pathname;if(/\\/friends/.test(p))return "friends";if(/\\/notifications/.test(p))return "notes";return "posts";}
var box=document.createElement("div");
box.style.cssText="position:fixed;z-index:2147483647;top:14px;right:14px;width:320px;background:#fff;color:#050505;border:1px solid #ced0d4;border-radius:8px;padding:14px 16px;font:14px/1.5 system-ui,sans-serif;box-shadow:0 10px 34px rgba(0,0,0,.22)";
box.innerHTML='<b>Friends-1000 快速匯入</b><div id="fbqS" style="margin-top:6px">準備中…</div><div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap"><button id="fbqGo" type="button" style="background:#1877f2;color:#fff;border:0;border-radius:6px;padding:6px 10px">抓這一頁</button><button id="fbqDl" type="button" style="background:#fff;border:1px solid #ced0d4;border-radius:6px;padding:6px 10px">下載 JSON</button><button id="fbqX" type="button" style="background:#fff;border:1px solid #ced0d4;border-radius:6px;padding:6px 10px">關閉</button></div><div style="margin-top:8px;color:#65676b;font-size:12px">只抓畫面上載入的近期內容，不是完整歷史。請依序打開朋友清單、通知、你的個人檔案，各按一次。Facebook 改版可能抓不到。資料只留在這台瀏覽器。</div>';
document.body.appendChild(box);
function st(t){var e=document.getElementById("fbqS");if(e)e.textContent=t;}
function summary(){var d=load();st("暫存："+d.friends.length+" 位朋友、"+d.events.length+" 筆通知、"+d.posts.length+" 則貼文。這一頁是"+({friends:"朋友清單",notes:"通知",posts:"貼文"}[pageKind()])+"。");}
var busy=false, cancelled=false;
async function scrollSome(times){var last=0,stable=0,n=0;while(!cancelled&&n<times&&stable<3){window.scrollTo(0,document.documentElement.scrollHeight);await sleep(900);var h=document.documentElement.scrollHeight;if(h===last)stable++;else{stable=0;last=h;}n++;}window.scrollTo(0,0);}
function toData(src){return new Promise(function(resolve){var im=new Image();im.crossOrigin="anonymous";im.onload=function(){try{var s=Math.min(im.naturalWidth,im.naturalHeight);if(!s){resolve(src);return;}var c=document.createElement("canvas");c.width=64;c.height=64;var x=c.getContext("2d");x.drawImage(im,(im.naturalWidth-s)/2,(im.naturalHeight-s)/2,s,s,0,0,64,64);resolve(c.toDataURL("image/jpeg",0.7));}catch(e){resolve("");}};im.onerror=function(){resolve("");};im.src=src;});}
async function grab(){
  if(busy)return; busy=true; cancelled=false;
  var d=load(); var now=Date.now(); var kind=pageKind();
  st("捲動載入中…");
  await scrollSome(kind==="friends"?18:kind==="notes"?10:8);
  if(cancelled){busy=false;summary();return;}
  if(kind==="friends"){
    var seen={}, imgs=document.querySelectorAll("img"), added=0;
    for(var i=0;i<imgs.length&&d.friends.length<800;i++){
      var img=imgs[i], a=img.closest("a[href]"); if(!a)continue;
      var key=keyOf(a.href); if(!key||seen[key])continue; seen[key]=1;
      var name=(img.getAttribute("alt")||a.getAttribute("aria-label")||"").trim();
      if(!name||name.length>40)continue;
      var src=img.currentSrc||img.src||"";
      var avatar="";
      if(src&&added<60){st("縮圖 "+(added+1)); avatar=await toData(src); if(avatar.indexOf("data:image")!==0)avatar=""; added++;}
      var url=cleanUrl(a.href);
      var idx=d.friends.findIndex(function(f){return f.profileUrl===url;});
      if(idx<0)d.friends.push({name:name,profileUrl:url,avatar:avatar});
      else if(avatar&&!d.friends[idx].avatar)d.friends[idx].avatar=avatar;
    }
  } else if(kind==="notes"){
    var rows=document.querySelectorAll('[role="listitem"],[role="article"]'), ne=0;
    for(var r=0;r<rows.length;r++){
      var row=rows[r], text=(row.innerText||"").slice(0,400);
      var k=kindOf(text); if(!k)continue;
      var link=row.querySelector("a[href]"); if(!link)continue;
      var nk=keyOf(link.href); if(!nk)continue;
      var nm=(link.innerText||link.getAttribute("aria-label")||"").trim().split("\\n")[0];
      if(!nm||nm.length>40){var im2=link.querySelector("img"); nm=im2?(im2.getAttribute("alt")||"").trim():"";}
      if(!nm||nm.length>40)continue;
      var ts=rel(text,now);
      var sig=nm+"|"+k+"|"+Math.floor(ts/3600000);
      if(d.events.some(function(e){return e.sig===sig;}))continue;
      d.events.push({name:nm,profileUrl:cleanUrl(link.href),kind:k,ts:ts,sig:sig});
      ne++;
    }
    st("這一頁新增通知 "+ne+" 筆");
  } else {
    var arts=document.querySelectorAll('[role="article"]'), np=0;
    for(var a=0;a<arts.length&&d.posts.length<40;a++){
      var art=arts[a], body=(art.innerText||"").trim();
      if(body.length<8)continue;
      var text=body.replace(/\\s+/g," ").slice(0,500);
      var ts=rel(body,now);
      var responders=[], seenN={};
      var links=art.querySelectorAll("a[href]");
      var author="";
      for(var j=0;j<links.length&&responders.length<80;j++){
        var L=links[j]; var pk=keyOf(L.href); if(!pk)continue;
        var pn=(L.innerText||"").trim().split("\\n")[0];
        var im3=L.querySelector("img[alt]");
        if((!pn||pn.length>40)&&im3)pn=(im3.getAttribute("alt")||"").trim();
        if(!pn||pn.length>40||seenN[pn])continue;
        seenN[pn]=1;
        if(!author){author=pn;continue;}
        var lk=L.innerText&&L.innerText.trim().length>1?"comment":"like";
        responders.push({name:pn,kind:lk});
      }
      if(responders.length===0)continue;
      var psig=text.slice(0,60);
      if(d.posts.some(function(p){return p.sig===psig;}))continue;
      d.posts.push({ts:ts,text:text,responders:responders,sig:psig});
      np++;
    }
    st("這一頁新增貼文 "+np+" 則");
  }
  if(d.friends.length>800)d.friends=d.friends.slice(0,800);
  if(d.events.length>3000)d.events=d.events.slice(-3000);
  save(d); busy=false; summary();
}
function download(){
  var d=load();
  var blob=new Blob([JSON.stringify(d)],{type:"application/json"});
  var u=URL.createObjectURL(blob); var a=document.createElement("a");
  a.href=u; a.download="quick-import.json"; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function(){URL.revokeObjectURL(u);},4000);
  st("已下載 quick-import.json。回到 Friends-1000，用「更多 → 快速匯入」選這個檔。");
}
document.getElementById("fbqGo").onclick=function(e){e.stopPropagation();grab();};
document.getElementById("fbqDl").onclick=function(e){e.stopPropagation();download();};
document.getElementById("fbqX").onclick=function(e){e.stopPropagation();cancelled=true;box.remove();window.__fbQOpen=0;};
summary();
})();`;

export const QUICK_BOOKMARKLET_HREF = `javascript:${encodeURIComponent(QUICK_BOOKMARKLET_CODE)}`;
