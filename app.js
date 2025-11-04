// Sky Doodle MVP - app.js
// Minimal SPA: drawing, resampling, normalization, greedy matching, visualization.

const drawCanvas = document.getElementById('drawCanvas');
const starCanvas = document.getElementById('starCanvas');
const dc = drawCanvas.getContext('2d');
const sc = starCanvas.getContext('2d');
const undoBtn = document.getElementById('undoBtn');
const clearBtn = document.getElementById('clearBtn');
const matchBtn = document.getElementById('matchBtn');
const status = document.getElementById('status');
const matchInfo = document.getElementById('matchInfo');
const pointsRange = document.getElementById('pointsRange');
const ptsLabel = document.getElementById('ptsLabel');

let stars = [];
let drawing = [];
let isDrawing = false;

// Star data loader: try remote API then fall back to local `stars.json`
// Configure a remote endpoint here (must allow CORS), or leave empty to use local file only.
const STAR_API = '';

function raDecToXY(ra, dec, raIsHours = false){
  // ra: degrees (0..360) or hours (0..24) if raIsHours=true
  const raDeg = raIsHours ? (ra * 15) : ra;
  const x = ((raDeg % 360) + 360) % 360 / 360; // 0..1
  const y = (dec + 90) / 180; // -90..90 -> 0..1
  return [x, y];
}

async function loadStars(){
  async function useLocal(){
    try {
      const csv = await fetch('stars.csv').then(r => r.text());
      const lines = csv.split('\n').slice(1); // skip header
      const parsed = lines.filter(line => line.trim()).map(line => {
        const cols = line.split(',').map(col => col.trim().replace(/^"/, '').replace(/"$/, ''));
        const [hr,name,,,varId,raHours,dec,vmag] = cols;
        return {
          id: varId || name || hr,
          name: (varId || name || `HR ${hr}`).replace(/^\s+/, ''),
          mag: Number(vmag),
          ra: Number(raHours), // in hours
          dec: Number(dec)
        };
      });
      // Keep all stars with valid coordinates and magnitude
      stars = parsed
        .filter(s => !isNaN(s.mag) && !isNaN(s.ra) && !isNaN(s.dec))
        .map(s => {
          const [x,y] = raDecToXY(s.ra, s.dec, true); // true = RA is in hours
          return {...s, x, y};
        });
      console.log(`Loaded ${stars.length} stars from CSV`);
      drawStarMap();
    } catch(e) {
      console.error('Failed to load star data', e);
      status.innerText = 'Failed to load star data';
    }
  }

  if(!STAR_API){
    await useLocal();
    return;
  }

  try{
    const res = await fetch(STAR_API);
    if(!res.ok) throw new Error('remote fetch failed: '+res.status);
    const data = await res.json();
    // Normalize different payload shapes into [{id,name,mag,x,y}]
    if(Array.isArray(data.stars)){
      stars = data.stars.map((s,i)=>({ id: s.id||s.name||`star${i}`, name: s.name||s.id||`Star ${i}`, mag: s.mag ?? 0, x: Number(s.x), y: Number(s.y) }));
    } else if(Array.isArray(data)){
      stars = data.map((s,i)=>{
        let x = s.x, y = s.y;
        if((x==null || y==null) && (s.ra!=null && s.dec!=null)){
          // attempt RA/Dec conversion (assume degrees by default)
          [x,y] = raDecToXY(Number(s.ra), Number(s.dec), false);
        }
        return { id: s.id||s.name||`star${i}`, name: s.name||s.id||`Star ${i}`, mag: s.mag ?? s.vmag ?? 0, x: Number(x), y: Number(y) };
      });
    } else if(data.result && Array.isArray(data.result)){
      stars = data.result.map((s,i)=>{
        let x = s.x ?? s.lng ?? null;
        let y = s.y ?? s.lat ?? null;
        if((x==null || y==null) && (s.ra!=null && s.dec!=null)) [x,y] = raDecToXY(Number(s.ra), Number(s.dec), false);
        return { id: s.id||s.name||`star${i}`, name: s.name||s.id||`Star ${i}`, mag: s.mag ?? 0, x: Number(x), y: Number(y) };
      });
    } else {
      // Unexpected shape: fall back to local
      console.warn('Unexpected star payload shape, falling back to local');
      await useLocal();
      return;
    }

    // final sanity: filter out any entries missing numeric x/y
    stars = stars.filter(s=>Number.isFinite(s.x) && Number.isFinite(s.y)).map(s=>({ ...s, x: Math.max(0, Math.min(1, s.x)), y: Math.max(0, Math.min(1, s.y)) }));
    if(stars.length===0) await useLocal(); else drawStarMap();
  }catch(err){
    console.warn('Remote star load failed, falling back to local stars.json', err);
    await useLocal();
  }
}

// start loading stars
loadStars();

// canvas sizing helper
function deviceSize(canvas){
  const rect = canvas.getBoundingClientRect();
  canvas.width = rect.width * devicePixelRatio;
  canvas.height = rect.height * devicePixelRatio;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(devicePixelRatio,0,0,devicePixelRatio,0,0);
}

function clearDrawCanvas(){
  dc.clearRect(0,0,drawCanvas.width,drawCanvas.height);
}

function drawUserPath(){
  clearDrawCanvas();
  if(drawing.length===0) return;
  dc.strokeStyle = '#ffd166';
  dc.lineWidth = 3;
  dc.beginPath();
  dc.moveTo(drawing[0][0], drawing[0][1]);
  for(let i=1;i<drawing.length;i++) dc.lineTo(drawing[i][0], drawing[i][1]);
  dc.stroke();
  // draw points
  for(const p of drawing){
    dc.fillStyle = '#fff';
    dc.beginPath();
    dc.arc(p[0],p[1],4,0,Math.PI*2);
    dc.fill();
  }
}

// drawing events
drawCanvas.addEventListener('pointerdown', e=>{
  isDrawing=true; drawing.push([e.offsetX,e.offsetY]); drawUserPath();
});
drawCanvas.addEventListener('pointermove', e=>{ if(!isDrawing) return; drawing.push([e.offsetX,e.offsetY]); drawUserPath(); });
window.addEventListener('pointerup', ()=>{ isDrawing=false; });

undoBtn.addEventListener('click', ()=>{ drawing.pop(); drawUserPath(); });
clearBtn.addEventListener('click', ()=>{ drawing=[]; drawUserPath(); matchInfo.innerText='No match yet.'; drawStarMap(); });

pointsRange.addEventListener('input', ()=>{ ptsLabel.innerText = pointsRange.value; });

// Resample to N points along polyline
function resamplePath(path, N){
  if(path.length===0) return [];
  // compute cumulative lengths
  const d = [0];
  for(let i=1;i<path.length;i++){
    const dx = path[i][0]-path[i-1][0];
    const dy = path[i][1]-path[i-1][1];
    d.push(d[d.length-1]+Math.hypot(dx,dy));
  }
  const total = d[d.length-1] || 1;
  const out = [];
  for(let i=0;i<N;i++){
    const t = (i/(N-1))*total;
    // find segment
    let idx = 0; while(idx+1<d.length && d[idx+1]<t) idx++;
    const t0 = d[idx];
    const t1 = d[Math.min(idx+1,d.length-1)];
    const seg = (t1-t0)||1;
    const alpha = (t - t0)/seg;
    const x = path[idx][0] + (path[Math.min(idx+1,path.length-1)][0]-path[idx][0])*alpha;
    const y = path[idx][1] + (path[Math.min(idx+1,path.length-1)][1]-path[idx][1])*alpha;
    out.push([x,y]);
  }
  return out;
}

// Normalize points: translate to centroid, scale to RMS=1
function normalizePoints(pts){
  const N = pts.length;
  const cx = pts.reduce((s,p)=>s+p[0],0)/N;
  const cy = pts.reduce((s,p)=>s+p[1],0)/N;
  const centered = pts.map(p=>[p[0]-cx, p[1]-cy]);
  const scale = Math.sqrt(centered.reduce((s,p)=>s+p[0]*p[0]+p[1]*p[1],0)/N) || 1;
  const scaled = centered.map(p=>[p[0]/scale, p[1]/scale]);
  return {pts:scaled, cx, cy, scale};
}

// optimal rotation via orthogonal Procrustes (solve R for A->B)
function optimalRotation(A,B){
  // A,B: arrays Nx2, already centered and scaled
  // compute 2x2 H = A^T B
  let H = [[0,0],[0,0]];
  for(let i=0;i<A.length;i++){
    H[0][0]+=A[i][0]*B[i][0]; H[0][1]+=A[i][0]*B[i][1];
    H[1][0]+=A[i][1]*B[i][0]; H[1][1]+=A[i][1]*B[i][1];
  }
  // compute SVD of 2x2 H, closed form
  const a=H[0][0], b=H[0][1], c=H[1][0], d=H[1][1];
  // compute rotation matrix using polar decomposition: R = H * (H^T H)^{-1/2}
  // For 2x2 we can use numeric SVD via simple approach: compute singular vectors via eigen
  // Here we find R by orthonormalizing columns
  // Using approach: compute orthonormal basis via Gram-Schmidt
  // Construct columns
  let u1 = [a,c]; let u2 = [b,d];
  // orthonormalize
  const norm1 = Math.hypot(u1[0],u1[1])||1; u1=[u1[0]/norm1,u1[1]/norm1];
  // project u2 on u1
  const dot = u1[0]*u2[0]+u1[1]*u2[1];
  let v2 = [u2[0]-dot*u1[0], u2[1]-dot*u1[1]];
  const norm2 = Math.hypot(v2[0],v2[1])||1; v2=[v2[0]/norm2, v2[1]/norm2];
  const R = [[u1[0], v2[0]],[u1[1], v2[1]]];
  return R;
}

function applyRotation(pts, R){
  return pts.map(p=>[R[0][0]*p[0]+R[0][1]*p[1], R[1][0]*p[0]+R[1][1]*p[1]]);
}

function procrustesDistance(A,B){
  // center+scale
  const an = normalizePoints(A).pts;
  const bn = normalizePoints(B).pts;
  const R = optimalRotation(an,bn);
  const Ar = applyRotation(an,R);
  let s=0; for(let i=0;i<Ar.length;i++){ const dx=Ar[i][0]-bn[i][0], dy=Ar[i][1]-bn[i][1]; s+=dx*dx+dy*dy; }
  return Math.sqrt(s/Ar.length);
}

// helper: from star x,y (0..1) to canvas coords
function starToCanvas(pt){
  const rect = starCanvas.getBoundingClientRect();
  return [pt[0]*rect.width, (1-pt[1])*rect.height];
}

function drawStarMap(highlightIds=[] , matchedSequence=[]){
  deviceSize(starCanvas);
  sc.clearRect(0,0,starCanvas.width,starCanvas.height);
  // draw background stars
  for(const s of stars){
    const [x,y] = starToCanvas([s.x,s.y]);
    const isHighlighted = highlightIds.includes(s.id);
    // Magnitude-based sizing: brighter = bigger (mag is inverse: smaller = brighter)
    const baseSize = isHighlighted ? 6 : Math.max(1.5, 4 - s.mag/2);
    const alpha = isHighlighted ? 1 : Math.min(1, Math.max(0.3, 1 - s.mag/6));
    sc.fillStyle = isHighlighted ? '#ffd166' : `rgba(255,255,255,${alpha})`;
    sc.beginPath(); sc.arc(x,y,baseSize,0,Math.PI*2); sc.fill();
  }
  // draw matched connections (if sequence)
  if(matchedSequence.length>0){
    sc.strokeStyle = '#ffd166'; sc.lineWidth=2; sc.beginPath();
    for(let i=0;i<matchedSequence.length;i++){
      const s = matchedSequence[i]; const [x,y]=starToCanvas([s.x,s.y]); if(i===0) sc.moveTo(x,y); else sc.lineTo(x,y);
    }
    sc.stroke();
    // labels
    sc.fillStyle='#fff'; sc.font='12px Arial';
    for(let i=0;i<matchedSequence.length;i++){
      const s = matchedSequence[i]; const [x,y]=starToCanvas([s.x,s.y]); sc.fillText(s.name, x+6, y-6);
    }
  }
}

// Matching engine: greedy sequence search
async function matchShape(userPts, opts={M:7,branch:5,timeout:900}){
  const startTime = performance.now();
  const M = opts.M;
  // prepare normalized user pattern in canvas coords
  const up = resamplePath(userPts, M);
  const un = normalizePoints(up).pts;

  // precompute star positions in canvas coordinates and normalized sequences when needed
  const rect = starCanvas.getBoundingClientRect();
  const starCanvasPts = stars.map(s=>[s.x*rect.width, (1-s.y)*rect.height]);

  // For speed: build KD-like nearest neighbors by simple distance sorts
  function nearestIndices(idx, k){
    const base = starCanvasPts[idx];
    const dists = starCanvasPts.map((p,i)=>({i,dist:(p[0]-base[0])**2+(p[1]-base[1])**2}));
    dists.sort((a,b)=>a.dist-b.dist);
    return dists.slice(1,k+1).map(x=>x.i);
  }

  let best = {score: Infinity, seq: null};

  const Nstars = stars.length;
  // Start from each star as seed (but bail out if time running)
  for(let seed=0; seed<Nstars; seed++){
    if(performance.now()-startTime > opts.timeout) break;
    // DFS stack: sequence of indices
    const stack = [[seed]];
    while(stack.length){
      if(performance.now()-startTime > opts.timeout) break;
      const seq = stack.pop();
      if(seq.length===M){
        // compute distance between sequence and user pattern
        const seqPts = seq.map(i=>starCanvasPts[i]);
        const dist = procrustesDistance(seqPts, up);
        if(dist < best.score){ best = {score:dist, seq:seq.slice()}; }
        continue;
      }
      // expand next candidates: pick nearest neighbors of last
      const last = seq[seq.length-1];
      const cand = nearestIndices(last, opts.branch);
      for(const c of cand){ if(seq.includes(c)) continue; stack.push(seq.concat(c)); }
    }
  }
  return best;
}

// UI glue
matchBtn.addEventListener('click', async ()=>{
  if(drawing.length<2){ status.innerText='Draw first.'; return; }
  status.innerText='Matching...';
  matchInfo.innerText='Working...';
  const M = Number(pointsRange.value);
  const t0 = performance.now();
  const best = await matchShape(drawing, {M, branch:6, timeout:900});
  const t1 = performance.now();
  if(best.seq===null){ status.innerText='No match found within time budget'; matchInfo.innerText='No match.'; drawStarMap(); return; }
  // map to stars
  const matchedStars = best.seq.map(i=>stars[i]);
  // draw
  drawStarMap(matchedStars.map(s=>s.id), matchedStars);
  status.innerText=`Done in ${(t1-t0).toFixed(0)} ms`;
  matchInfo.innerHTML = `Score: ${best.score.toFixed(3)} — matched ${matchedStars.length} stars.`;
});

// initial draw canvas size
function resizeCanvases(){
  const r = drawCanvas.getBoundingClientRect();
  drawCanvas.width = r.width * devicePixelRatio; drawCanvas.height = r.height * devicePixelRatio; dc.setTransform(devicePixelRatio,0,0,devicePixelRatio,0,0);
  drawUserPath();
  drawStarMap();
}
window.addEventListener('resize', ()=>{ resizeCanvases(); });
// initial
setTimeout(()=>{ resizeCanvases(); }, 50);
