(() => {
  const dialog = document.getElementById('peers'), title = document.getElementById('peerTitle');
  const input = document.getElementById('peerInput'), output = document.getElementById('peerOutput');
  const accept = document.getElementById('peerAccept'), status = document.getElementById('peerStatus');
  const sessions = new Set(), peers = new Map();
  const freshCode = '새 초대 코드로 다시 시도하세요';
  let pending = null, host = false, identity = '', nickname = '', game = null, operation = 0;
  const emit = (kind, id, name, value) => game?.SendMessage('Z-Walker', 'BrowserPeerEvent', JSON.stringify({kind,id,name,value}));
  const encode = desc => btoa(JSON.stringify({type:desc.type,sdp:desc.sdp,retry:true}));
  function decode(text, type) {
    const raw = text.trim().split('#invite=').pop();
    if (raw.length > 32000) throw Error('코드 길이 초과');
    const desc = JSON.parse(atob(raw));
    if (desc.type !== type || typeof desc.sdp !== 'string') throw Error('코드 형식을 확인하세요');
    if (!/^a=candidate:/m.test(desc.sdp)) throw Error('직접 연결 주소가 없는 코드입니다 · '+freshCode);
    return desc;
  }
  function drop(s) {
    if (!sessions.delete(s)) return;
    clearTimeout(s.timer);
    clearTimeout(s.snapshotTimer);
    clearInterval(s.loginTimer);
    if (pending === s) pending = null;
    if (peers.get(s.id) === s) { peers.delete(s.id); emit('closed', s.id); }
    s.pc.close();
  }
  function fail(s, message) {
    const isPending = pending === s;
    drop(s);
    if (!isPending) return;
    output.value = '';
    status.textContent = message;
    if (s.host) accept.textContent = '초대 다시 생성';
    accept.disabled = false;
  }
  function deadline(s, milliseconds, message) {
    clearTimeout(s.timer);
    s.timer = setTimeout(() => fail(s, message), milliseconds);
  }
  function queueSnapshot(s, snapshot) {
    // A busy guest can receive several seconds of ordered snapshots at once after loading the world.
    s.snapshot = snapshot;
    if (s.snapshotTimer) return;
    s.snapshotTimer = setTimeout(() => {
      s.snapshotTimer = null;
      const latest = s.snapshot;
      s.snapshot = null;
      if (!sessions.has(s)) return;
      try { emit('data', s.id, '', latest); }
      catch (_) { fail(s, '게임 상태를 동기화하지 못했습니다 · '+freshCode); }
    }, 16);
  }
  function bind(s, channel) {
    s.channel = channel;
    const lost = () => fail(s, '연결이 끊겼습니다 · '+freshCode);
    function sendLogin() {
      if (s.ready || s.loginCount >= 8 || channel.readyState !== 'open') return;
      s.loginCount++;
      try { channel.send(JSON.stringify({login:s.identity,name:s.nickname.slice(0,18),version:1})); }
      catch (_) { lost(); }
    }
    channel.onmessage = evt => {
      if (!sessions.has(s)) return;
      try {
        if (typeof evt.data !== 'string' || evt.data.length > 12000) throw Error();
        const data = JSON.parse(evt.data);
        if (!s.ready) {
          if (s.host) {
            if (data.version!==1 || !/^[a-f0-9]{32}$/.test(data.login) || peers.has(data.login) || peers.size>=8) throw Error();
            s.id=data.login; s.ready=true; peers.set(s.id,s); channel.send('{"welcome":1}'); s.welcomes=1;
          } else {
            // Snapshots can arrive while the guest is still waiting for a repeated welcome.
            if (s.retry && typeof data.part==='string' && typeof data.last==='boolean') return;
            if (data.welcome!==1) throw Error();
            s.id=''; s.ready=true; peers.set('',s);
          }
          clearInterval(s.loginTimer);
          clearTimeout(s.timer); if(pending===s) pending=null;
          dialog.hidden=true; document.getElementById('game').focus(); emit('open',s.id,String(data.name||'').slice(0,18)); return;
        }
        if (s.retry && s.host && data.version===1 && data.login===s.id) {
          if (s.welcomes < 8) { channel.send('{"welcome":1}'); s.welcomes++; }
          return;
        }
        if (s.retry && !s.host && data.welcome===1) return;
        const limit = s.host ? 8192 : 524288;
        if(typeof data.part!=='string' || typeof data.last!=='boolean' || s.inbox.length+data.part.length>limit) throw Error();
        s.inbox+=data.part;
        if(!data.last) return;
        const whole=s.inbox;s.inbox='';
        if (!s.host) { queueSnapshot(s, whole); return; }
        const now=performance.now();
        if(now-s.window>=1000){s.window=now;s.count=0;}
        if(++s.count>130)throw Error();
        emit('data',s.id,'',whole);
      } catch (_) { fail(s, '참가 응답을 확인하지 못했습니다 · '+freshCode); }
    };
    const opened = () => {
      if (!sessions.has(s) || s.opened) return;
      s.opened = true;
      if (!s.ready) deadline(s, 8000, '참가 응답 시간이 초과됐습니다 · '+freshCode);
      if (!s.host) sendLogin();
    };
    channel.onclose = lost;
    channel.onerror = lost;
    channel.onopen = opened;
    if (!s.host && s.retry) s.loginTimer = setInterval(() => {
      if (s.opened) sendLogin();
      else if (channel.readyState === 'open') opened();
    }, 750);
    if (channel.readyState === 'open') opened();
  }
  function newPeer() {
    if(pending) drop(pending);
    if(sessions.size>=8) throw Error('참가 정원 초과');
    const pc=new RTCPeerConnection({iceServers:[]});
    const s={pc,host,identity,nickname,id:undefined,ready:false,opened:false,retry:false,loginCount:0,inbox:'',count:0,window:performance.now()};
    sessions.add(s); pending=s;
    deadline(s, 300000, '초대가 만료됐습니다 · '+freshCode);
    pc.onconnectionstatechange=()=>{
      if (pc.connectionState === 'failed') fail(s, '직접 연결할 수 없습니다 · 같은 네트워크에서 '+freshCode);
    };
    pc.ondatachannel=e=>{
      if (!s.host && !s.channel && sessions.has(s)) bind(s,e.channel);
      else if (s.channel !== e.channel) e.channel.close();
    };
    return s;
  }
  async function gather(pc, desc) {
    await pc.setLocalDescription(desc);
    if(pc.iceGatheringState!=='complete') await new Promise(resolve=>{
      const finish=()=>{clearTimeout(timer);pc.removeEventListener('icegatheringstatechange',check);resolve();};
      const check=()=>{if(pc.iceGatheringState==='complete')finish();};
      const timer=setTimeout(finish,12000);pc.addEventListener('icegatheringstatechange',check);check();
    });
    if (!/^a=candidate:/m.test(pc.localDescription?.sdp || '')) throw Error('직접 연결 주소를 찾지 못했습니다 · '+freshCode);
    return encode(pc.localDescription);
  }
  async function operate(fn) {
    const current = ++operation;
    accept.disabled=true;
    try { await fn(); }
    catch (e) {
      if (current === operation) {
        status.textContent='연결 실패 · '+e.message;
        if (host && !pending) accept.textContent='초대 다시 생성';
      }
    }
    finally {if (current === operation) accept.disabled=false;}
  }
  function invite() {
    return operate(async()=>{
      const s=newPeer();
      output.value=''; input.value='';
      accept.textContent='연결';
      status.textContent='초대 코드 생성 중';
      try {
        bind(s,s.pc.createDataChannel('z-walker',{ordered:true}));
        const code=await gather(s.pc,await s.pc.createOffer());
        if (pending !== s) return;
        output.value='ZW1#invite='+code;
        status.textContent='초대 코드를 보내고 참가자의 응답 코드를 입력하세요';
      } catch (e) { fail(s, '초대 생성 실패 · '+e.message); }
    });
  }
  accept.onclick=()=>{
    if (host && !pending) return invite();
    return operate(async()=>{
      if(host){
        const s=pending, answer=decode(input.value,'answer');
        if (s.pc.remoteDescription) return;
        s.retry=answer.retry===true;
        try { await s.pc.setRemoteDescription(answer); }
        catch (_) { throw Error('이 초대에서 생성한 응답 코드인지 확인하세요'); }
        if (pending !== s) return;
        if (!s.opened) deadline(s, 15000, '직접 연결 시간이 초과됐습니다 · 같은 네트워크에서 '+freshCode);
        status.textContent='참가자 연결 중';
      }else{
        const offer=decode(input.value,'offer'),s=newPeer();
        s.retry=offer.retry===true;
        output.value='';
        status.textContent='응답 코드 생성 중';
        try {
          await s.pc.setRemoteDescription(offer);
          const code=await gather(s.pc,await s.pc.createAnswer());
          if (pending !== s) return;
          output.value=code;
          status.textContent='응답 코드를 복사해 호스트에게 보내세요';
        } catch (e) { fail(s, '응답 생성 실패 · '+e.message); }
      }
    });
  };
  document.getElementById('peerCopy').onclick=async()=>{
    if(!output.value)return; output.focus();output.select();
    try{await navigator.clipboard.writeText(output.value);status.textContent='복사됨';}catch(_){document.execCommand('copy');}
  };
  document.getElementById('peerClose').onclick=()=>{dialog.hidden=true;document.getElementById('game').focus();};
  window.walkerPeers={
    attach(instance){game=instance;},
    panel(isHost,id,name){
      ++operation; accept.disabled=false;
      host=isHost;identity=id;nickname=name;dialog.hidden=false;
      title.textContent=host?'LAN 협동 초대':'LAN 협동 참가';input.value=!host&&location.hash.startsWith('#invite=')?location.href:'';
      document.getElementById('peerInputLabel').textContent=host?'참가자 응답 코드':'호스트 초대 코드';
      document.getElementById('peerOutputLabel').textContent=host?'초대 코드':'응답 코드';
      accept.textContent=host?'연결':'응답 생성';output.value='';
      if(host) invite();
      else status.textContent='같은 네트워크의 호스트가 발급한 초대 코드를 입력하세요';
    },
    send(id,text){
      const s=peers.get(id), channel=s?.channel;
      if(!channel || channel.readyState!=='open' || channel.bufferedAmount>(s.host?131072:32768) || text.length>(s.host?524288:8192))return;
      for(let i=0;i<text.length;i+=4000)channel.send(JSON.stringify({part:text.slice(i,i+4000),last:i+4000>=text.length}));
    },
    stop(){ ++operation;dialog.hidden=true;peers.clear();for(const s of [...sessions])drop(s);pending=null; }
  };
})();
