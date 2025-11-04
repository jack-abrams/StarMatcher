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
const starStats = document.getElementById('starStats');
const matchButtonLabel = matchBtn.innerText;
const MATCH_TIMEOUT = 3000; // ms budget for shape matching
const SIMPLE_MATCH_TIMEOUT = 1000; // shorter timeout for simple patterns

let stars = [];
let drawing = [];
let isDrawing = false;
let isMatching = false;
let logs = [];
const downloadLogsBtn = document.getElementById('downloadLogsBtn');
const logPanel = document.getElementById('logPanel');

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

function updateStarStats(sourceLabel=''){
  if(!starStats) return;
  if(!stars.length){
    starStats.innerText = 'No stars available';
    return;
  }
  const label = sourceLabel ? `${stars.length} stars (${sourceLabel})` : `${stars.length} stars loaded`;
  starStats.innerText = label;
}

function logEvent(type, data={}){
  const entry = Object.assign({ t: new Date().toISOString(), type }, data);
  logs.push(entry);
  // append to visible panel if present
  if(logPanel){
    if(logPanel.textContent && logPanel.textContent.trim() === 'No logs yet.') logPanel.textContent = '';
    logPanel.textContent += JSON.stringify(entry) + '\n';
    logPanel.scrollTop = logPanel.scrollHeight;
  }
  console.log('[LOG]', entry);
}

function downloadLogs(){
  const content = logs.length ? JSON.stringify(logs, null, 2) : '[]';
  const blob = new Blob([content], {type:'application/json'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `starmatcher-logs-${new Date().toISOString().replace(/[:.]/g,'-')}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

if(downloadLogsBtn) downloadLogsBtn.addEventListener('click', downloadLogs);

async function loadStars(){
  async function useLocal(){
    try {
      const csv = await fetch('stars.csv').then(r => r.text());
      const lines = csv.split('\n').slice(1); // skip header
      function parseCSVLine(line){
        const cols = [];
        let cur = '';
        let inQuotes = false;
        for(let i=0;i<line.length;i++){
          const ch = line[i];
          if(ch === '"') { inQuotes = !inQuotes; continue; }
          if(ch === ',' && !inQuotes){ cols.push(cur); cur = ''; continue; }
          cur += ch;
        }
        cols.push(cur);
        return cols.map(c=>c.trim());
      }
      const parsed = lines.filter(line => line.trim()).map(line => {
        const cols = parseCSVLine(line);
        const hr = cols[0];
        const name = cols[1];
        const varId = cols[4];
        const raRaw = Number(cols[5]);
        const decRaw = Number(cols[6]);
        const vmag = Number(cols[7]);
        return {
          id: varId || name || hr,
          name: (varId || name || `HR ${hr}`).replace(/^\s+/, ''),
          mag: vmag,
          ra: raRaw,
          dec: decRaw
        };
      });
      // Keep all stars with valid coordinates and magnitude
      stars = parsed
        .filter(s => Number.isFinite(s.mag) && Number.isFinite(s.ra) && Number.isFinite(s.dec))
        .map(s => {
          // Detect whether RA is in hours (0..24) or degrees (0..360).
          const raIsHours = Math.abs(s.ra) <= 24;
          const [x,y] = raDecToXY(s.ra, s.dec, raIsHours);
          return {...s, x, y};
        });
      console.log(`Loaded ${stars.length} stars from CSV`);
      drawStarMap();
      updateStarStats('local CSV');
      status.innerText = 'Stars ready — draw a path.';
  logEvent('stars_loaded', { source: 'local CSV', count: stars.length });
    } catch(e) {
      console.error('Failed to load star data', e);
      status.innerText = 'Failed to load star data';
      updateStarStats();
      logEvent('stars_load_failed', { error: String(e) });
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
    if(stars.length===0){
      await useLocal();
    } else {
      drawStarMap();
      updateStarStats('remote source');
      status.innerText = 'Stars ready — draw a path.';
      logEvent('stars_loaded', { source: 'remote', count: stars.length });
    }
  }catch(err){
    console.warn('Remote star load failed, falling back to local stars.json', err);
    logEvent('stars_load_failed', { error: String(err) });
    await useLocal();
  }
}

// start loading stars
status.innerText = 'Loading stars…';
loadStars();

// canvas sizing helper
// Ensure both canvases share the same square displayed size and proper high-DPI buffer
function syncCanvasSizes(){
  // Determine displayed size from the containers; use the smaller width to keep them equal
  const leftRect = drawCanvas.getBoundingClientRect();
  const rightRect = starCanvas.getBoundingClientRect();
  const size = Math.floor(Math.min(leftRect.width, rightRect.width));
  // Apply CSS size (layout) so pointer coordinates align with CSS pixels
  drawCanvas.style.width = `${size}px`;
  drawCanvas.style.height = `${size}px`;
  starCanvas.style.width = `${size}px`;
  starCanvas.style.height = `${size}px`;
  // Set backing buffer for high DPI
  const pix = Math.max(1, Math.round(size * devicePixelRatio));
  drawCanvas.width = pix; drawCanvas.height = pix; dc.setTransform(devicePixelRatio,0,0,devicePixelRatio,0,0);
  starCanvas.width = pix; starCanvas.height = pix; sc.setTransform(devicePixelRatio,0,0,devicePixelRatio,0,0);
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
  isDrawing=true;
  const startPoint = [e.offsetX,e.offsetY];
  drawing.push(startPoint);  // Add to existing points instead of clearing
  drawUserPath();
  if(!isMatching) status.innerText = drawing.length >= 1 ? 'Ready to match' : 'Add more points';
});
// Merge points that are very close together (within 5 pixels)
function shouldAddPoint(newPt) {
  if (drawing.length === 0) return true;
  const lastPt = drawing[drawing.length - 1];
  const dx = newPt[0] - lastPt[0];
  const dy = newPt[1] - lastPt[1];
  return Math.hypot(dx, dy) > 5;
}

drawCanvas.addEventListener('pointermove', e=>{ 
  if(!isDrawing) return; 
  const newPoint = [e.offsetX, e.offsetY];
  // Only add points that are sufficiently spaced from the last point
  if (shouldAddPoint(newPoint)) {
    drawing.push(newPoint);
    // Redraw the path with the new point
    drawUserPath();
    drawUserPath();
  }
});
window.addEventListener('pointerup', ()=>{
  if(!isDrawing) return;
  isDrawing=false;
  drawUserPath(); // Final redraw to ensure clean path
  if(!isMatching) status.innerText = drawing.length >= 1 ? 'Ready to match' : 'Add more points';
});

undoBtn.addEventListener('click', ()=>{
  if(drawing.length===0) return;
  drawing.pop();
  drawUserPath();
  status.innerText = drawing.length ? 'Undo applied' : 'Canvas cleared';
});
clearBtn.addEventListener('click', ()=>{
  drawing=[];
  drawUserPath();
  matchInfo.innerText='No match yet.';
  drawStarMap();
  if(!isMatching) status.innerText='Canvas cleared — start a new sketch.';
});

pointsRange.addEventListener('input', ()=>{ ptsLabel.innerText = pointsRange.value; });
ptsLabel.innerText = pointsRange.value;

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
  if(N===0) return {pts:[], cx:0, cy:0, scale:1, variance:0};
  const cx = pts.reduce((s,p)=>s+p[0],0)/N;
  const cy = pts.reduce((s,p)=>s+p[1],0)/N;
  const centered = pts.map(p=>[p[0]-cx, p[1]-cy]);
  const variance = centered.reduce((s,p)=>s+p[0]*p[0]+p[1]*p[1],0)/N;
  const scale = Math.sqrt(variance) || 1;
  const scaled = centered.map(p=>[p[0]/scale, p[1]/scale]);
  return {pts:scaled, cx, cy, scale, variance};
}

// Ramer-Douglas-Peucker polyline simplification to extract keypoints (epsilon in CSS pixels)
function rdp(points, epsilon){
  if(points.length <= 2) return points;
  
  // Find point with max distance from line between start and end
  const start = points[0];
  const end = points[points.length-1];
  let maxDist = 0;
  let maxIdx = 0;
  
  for(let i = 1; i < points.length-1; i++) {
    const point = points[i];
    // Distance from point to line
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    const len = Math.sqrt(dx*dx + dy*dy);
    const dist = Math.abs((dy*point[0] - dx*point[1] + end[0]*start[1] - end[1]*start[0]) / len);
    if(dist > maxDist) {
      maxDist = dist;
      maxIdx = i;
    }
  }
  
  if(maxDist > epsilon) {
    // Split and recurse
    const left = rdp(points.slice(0, maxIdx+1), epsilon);
    const right = rdp(points.slice(maxIdx), epsilon);
    return left.slice(0, -1).concat(right);
  }
  
  return [start, end];
  if(points.length < 3) return points.slice();
  function perpDist(pt, a, b){
    const x = pt[0], y = pt[1];
    const x1 = a[0], y1 = a[1];
    const x2 = b[0], y2 = b[1];
    const num = Math.abs((y2-y1)*x - (x2-x1)*y + x2*y1 - y2*x1);
    const den = Math.hypot(y2-y1, x2-x1) || 1;
    return num/den;
  }
  function recurse(pts, first, last, eps, out){
    let maxd = 0, idx = -1;
    for(let i = first+1; i<last; i++){
      const d = perpDist(pts[i], pts[first], pts[last]);
      if(d > maxd){ maxd = d; idx = i; }
    }
    if(maxd > eps){
      recurse(pts, first, idx, eps, out);
      recurse(pts, idx, last, eps, out);
    } else {
      out.push(pts[first]);
    }
  }
  const out = [];
  recurse(points, 0, points.length-1, epsilon, out);
  out.push(points[points.length-1]);
  return out;
}

// optimal rotation via orthogonal Procrustes (solve R for A->B)
function optimalRotation(A,B){
  // A,B: arrays Nx2, already centered and scaled
  let c1 = 0;
  let c2 = 0;
  for(let i=0;i<A.length;i++){
    const ax = A[i][0], ay = A[i][1];
    const bx = B[i][0], by = B[i][1];
    c1 += ax*bx + ay*by;
    c2 += ax*by - ay*bx;
  }
  const norm = Math.hypot(c1, c2) || 1;
  const cos = c1 / norm;
  const sin = c2 / norm;
  return [[cos, -sin],[sin, cos]];
}

function applyRotation(pts, R){
  return pts.map(p=>[R[0][0]*p[0]+R[0][1]*p[1], R[1][0]*p[0]+R[1][1]*p[1]]);
}

function procrustesDistance(A,B,{allowMirror=true, targetIsNormalized=false}={}){
  // Calculate size penalty based on pattern extent
  const patternBox = A.reduce((box, pt) => ({
    minX: Math.min(box.minX, pt[0]),
    maxX: Math.max(box.maxX, pt[0]),
    minY: Math.min(box.minY, pt[1]),
    maxY: Math.max(box.maxY, pt[1])
  }), { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity });
  
  const patternSize = Math.max(
    patternBox.maxX - patternBox.minX,
    patternBox.maxY - patternBox.minY
  );
  
  // Calculate desired minimum size (40% of canvas width)
  const canvasWidth = starCanvas.getBoundingClientRect().width;
  const minSize = canvasWidth * 0.4;
  const sizePenalty = Math.max(0, 0.5 * (1 - patternSize / minSize));
  
  // center+scale
  const anData = normalizePoints(A);
  const an = anData.pts;
  const bn = targetIsNormalized ? B : normalizePoints(B).pts;
  if(an.length===0 || bn.length===0) return Infinity;
  
  function distFor(source){
    const R = optimalRotation(source,bn);
    const Ar = applyRotation(source,R);
    let s=0;
    for(let i=0;i<Ar.length;i++){
      const dx=Ar[i][0]-bn[i][0];
      const dy=Ar[i][1]-bn[i][1];
      s+=dx*dx+dy*dy;
    }
    return Math.sqrt(s/Ar.length);
  }

  let best = { score: distFor(an), isMirrored: false };
  if(allowMirror){
    const mirrored = an.map(p=>[-p[0], p[1]]);
    const mirrorScore = distFor(mirrored);
    if (mirrorScore < best.score) {
      best = { score: mirrorScore, isMirrored: true };
    }
  }
  
  // Add size penalty to final score
  return {
    score: best.score + sizePenalty,
    isMirrored: best.isMirrored
  };
}

// helper: from star x,y (0..1) to canvas coords
function starToCanvas(pt){
  const canvasRect = starCanvas.getBoundingClientRect();
  return [pt[0]*canvasRect.width, (1-pt[1])*canvasRect.height];
}

function drawStarMap(highlightIds=[] , matchedSequence=[]){
  // keep canvases synced so coordinates align between the two
  syncCanvasSizes();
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

// Matching engine: greedy sequence with spatial distribution constraints
async function matchShape(userPts, opts={M:7,branch:5,timeout:MATCH_TIMEOUT, seedsLimit:0}){
  const startTime = performance.now();
  const timeLimit = startTime + (opts.timeout ?? 90000);
  
  // Get canvas dimensions and compute star positions first, before any async operations
  const canvasRect = starCanvas.getBoundingClientRect();
  const allStarCanvasPts = stars.map(s=>[s.x*canvasRect.width, (1-s.y)*canvasRect.height]);
  
  // Yield to UI thread periodically to check timeout
  const checkTimeout = async () => {
    if (performance.now() > timeLimit) {
      throw new Error('Operation timed out');
    }
    await new Promise(r => setTimeout(r, 0));
  };
  
  const M = opts.M;
  const branchFactor = opts.branch ?? 5;
  const seedsLimit = opts.seedsLimit || 0; // 0 means no limit
  
  // First apply RDP to get key points from user's drawing
  // For very small drawings (triangles/quads), skip RDP so clicks are preserved
  let keyPoints;
  if (userPts.length <= 4) {
    keyPoints = userPts.slice();
  } else {
    const epsilon = canvasRect.width * 0.01; // 1% of canvas width as epsilon
    keyPoints = rdp(userPts, epsilon);
  }

  // If we have too few keypoints, fall back to uniform resampling
  const useKeyPoints = keyPoints.length >= 4 && keyPoints.length <= M+2;
  
  // For very simple patterns (2-3 points), use a simplified matching strategy
  if (userPts.length <= 3) {
    const startPoint = userPts[0];
    const endPoint = userPts[userPts.length - 1];
    const length = Math.hypot(endPoint[0] - startPoint[0], endPoint[1] - startPoint[1]);
    const angle = Math.atan2(endPoint[1] - startPoint[1], endPoint[0] - startPoint[0]);
    
    // Early exit for very short lines to prevent noise matching
  if (length < canvasRect.width * 0.05) { // Less than 5% of canvas width
      return {score: Infinity, seq: null};
    }
    
    // Pre-filter by brightness and bin by position for faster spatial lookup
    const brightestStars = stars
      .map((s, i) => ({star: s, index: i, mag: s.mag || 99}))
      .sort((a, b) => a.mag - b.mag)
      .slice(0, 100); // Only consider the 100 brightest stars
    
    // Create spatial bins for faster neighbor lookup
    const GRID_SIZE = 10;
    const spatialBins = new Array(GRID_SIZE * GRID_SIZE).fill().map(() => []);
    
    brightestStars.forEach((starInfo, i) => {
      const {star, index} = starInfo;
      const binX = Math.floor(star.x * GRID_SIZE);
      const binY = Math.floor(star.y * GRID_SIZE);
      const binIndex = binY * GRID_SIZE + binX;
      spatialBins[binIndex].push(i);
    });
    
    let bestScore = Infinity;
    let bestSeq = null;

      // Calculate search radius based on line length
      const searchBinRadius = Math.max(1, Math.ceil(length / (canvasRect.width / GRID_SIZE)));
      
      let checkedPairs = 0;
      // Try each star as a starting point
      for (let i = 0; i < brightestStars.length; i++) {
        await checkTimeout(); // Check timeout periodically
        
        const startStar = brightestStars[i].star;
        const p1 = allStarCanvasPts[brightestStars[i].index];
        
        // Get bin coordinates for this star
        const binX = Math.floor(startStar.x * GRID_SIZE);
        const binY = Math.floor(startStar.y * GRID_SIZE);
        
        // Search only in nearby bins based on line length
        const nearbyStars = new Set();
        for (let dy = -searchBinRadius; dy <= searchBinRadius; dy++) {
          for (let dx = -searchBinRadius; dx <= searchBinRadius; dx++) {
            const searchX = binX + dx;
            const searchY = binY + dy;
            if (searchX >= 0 && searchX < GRID_SIZE && searchY >= 0 && searchY < GRID_SIZE) {
              const binIndex = searchY * GRID_SIZE + searchX;
              spatialBins[binIndex].forEach(j => nearbyStars.add(j));
            }
          }
        }
        
        // Look for matching end points only in nearby bins
        for (const j of nearbyStars) {
          if (i === j) continue;
          
          checkedPairs++;
          if (checkedPairs % 500 === 0) await checkTimeout();
          
          const p2 = allStarCanvasPts[brightestStars[j].index];
          const testLen = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
          
          // Stricter length matching for simple lines
          const lenDiff = Math.abs(testLen - length) / length;
          if (lenDiff > 0.2) continue; // Only consider pairs within 20% of target length
          
          const testAngle = Math.atan2(p2[1] - p1[1], p2[0] - p1[0]);
          let angleDiff = Math.abs(testAngle - angle);
          if (angleDiff > Math.PI) angleDiff = 2 * Math.PI - angleDiff;
          
          // Stricter angle matching for simple lines
          if (angleDiff > Math.PI/6) continue; // Only consider pairs within 30 degrees
          
    // Calculate pattern size as percentage of canvas
    const patternSize = testLen / canvasRect.width;
    const sizePenalty = Math.max(0, 0.5 - patternSize); // Penalize if less than 50% of canvas width
    
    const score = lenDiff * 2 + angleDiff + sizePenalty;
    if (score < bestScore && score < 0.3) { // Stricter maximum score threshold
      bestScore = score;
      bestSeq = [brightestStars[i].index, brightestStars[j].index];
    }          // Early exit if we found a very good match
          if (bestScore < 0.1) break;
        }
      }    return bestSeq ? {score: bestScore, seq: bestSeq} : {score: Infinity, seq: null};
  }

    // Special-case: exact triangle matching for 3-point drawings
    if (userPts.length === 3) {
      // compute user triangle side lengths
      const ua = userPts[0], ub = userPts[1], uc = userPts[2];
      const ul = [
        Math.hypot(ua[0]-ub[0], ua[1]-ub[1]),
        Math.hypot(ub[0]-uc[0], ub[1]-uc[1]),
        Math.hypot(uc[0]-ua[0], uc[1]-ua[1])
      ];
      const uMax = Math.max(...ul);
      if (uMax < canvasRect.width * 0.03) { // too small
        return {score: Infinity, seq: null};
      }
      const uRat = ul.map(x => x / uMax).sort((a,b)=>a-b);

      // Candidate stars: use brightest stars up to seedsLimit or 400
      const seedCount = seedsLimit > 0 ? Math.min(seedsLimit, 400) : 300;
      const brightestStars = stars
        .map((s,i)=>({star:s,index:i,mag:s.mag||99}))
        .sort((a,b)=>a.mag-b.mag)
        .slice(0, seedCount);

      const GRID_SIZE = 12;
      const spatialBins = new Array(GRID_SIZE * GRID_SIZE).fill().map(()=>[]);
      brightestStars.forEach((si, idx)=>{
        const bx = Math.max(0, Math.min(GRID_SIZE-1, Math.floor(si.star.x * GRID_SIZE)));
        const by = Math.max(0, Math.min(GRID_SIZE-1, Math.floor(si.star.y * GRID_SIZE)));
        spatialBins[by*GRID_SIZE + bx].push(idx);
      });

      let bestScore = Infinity; let bestSeq = null;
      const tol = 0.14; // 14% tolerance on normalized side ratios
      const maxNeighborPixels = uMax * 1.6; // search radius in pixels

      // helper to gather nearby bright indices for a bright-star index
      const gatherNearby = (siIdx) => {
        const s = brightestStars[siIdx].star;
        const bx = Math.floor(s.x * GRID_SIZE);
        const by = Math.floor(s.y * GRID_SIZE);
        const radiusBins = Math.ceil((maxNeighborPixels) / (canvasRect.width / GRID_SIZE));
        const set = new Set();
        for(let dy=-radiusBins; dy<=radiusBins; dy++){
          for(let dx=-radiusBins; dx<=radiusBins; dx++){
            const nx = bx+dx, ny = by+dy;
            if(nx<0||ny<0||nx>=GRID_SIZE||ny>=GRID_SIZE) continue;
            spatialBins[ny*GRID_SIZE + nx].forEach(j=>set.add(j));
          }
        }
        return Array.from(set).filter(j=>j!==siIdx);
      };

      // iterate seeds
      for(let ai=0; ai<brightestStars.length; ai++){
        await checkTimeout();
        const aIdx = brightestStars[ai].index; const aPt = allStarCanvasPts[aIdx];
        const neigh = gatherNearby(ai);
        // limit neighbors to reasonable size to avoid n^2 blowup
        if(neigh.length > 120) neigh.length = 120;
        for(let ni=0; ni<neigh.length; ni++){
          const bi = neigh[ni]; const bIdx = brightestStars[bi].index; const bPt = allStarCanvasPts[bIdx];
          for(let nj=ni+1; nj<neigh.length; nj++){
            const ci = neigh[nj]; const cIdx = brightestStars[ci].index; const cPt = allStarCanvasPts[cIdx];
            // compute star triangle side lengths
            const sl = [
              Math.hypot(aPt[0]-bPt[0], aPt[1]-bPt[1]),
              Math.hypot(bPt[0]-cPt[0], bPt[1]-cPt[1]),
              Math.hypot(cPt[0]-aPt[0], cPt[1]-aPt[1])
            ];
            const sMax = Math.max(...sl);
            if (Math.abs(sMax - uMax) / uMax > 0.6) continue; // very different scale
            const sRat = sl.map(x=>x/sMax).sort((a,b)=>a-b);
            // compute ratio difference
            const diff = Math.max(Math.abs(sRat[0]-uRat[0]), Math.abs(sRat[1]-uRat[1]), Math.abs(sRat[2]-uRat[2]));
            if(diff > tol) continue;
            // score: small diff plus size penalty
            const sizePenalty = Math.max(0, 0.5 - (sMax/canvasRect.width));
            const score = diff + sizePenalty;
            if(score < bestScore){ bestScore = score; bestSeq = [aIdx, bIdx, cIdx]; }
            if(bestScore < 0.08) break;
          }
          if(bestScore < 0.08) break;
        }
        if(bestScore < 0.08) break;
      }
      return bestSeq ? {score: bestScore, seq: bestSeq} : {score: Infinity, seq: null};
    }

  // For more complex patterns, use the full matching algorithm
  const up = useKeyPoints ? resamplePath(keyPoints, M) : resamplePath(userPts, M);
  
  // Calculate desired pattern size (at least 40% of canvas width)
  const userBox = up.reduce((box, pt) => ({
    minX: Math.min(box.minX, pt[0]),
    maxX: Math.max(box.maxX, pt[0]),
    minY: Math.min(box.minY, pt[1]),
    maxY: Math.max(box.maxY, pt[1])
  }), { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity });
  
  const userSize = Math.max(
    userBox.maxX - userBox.minX,
    userBox.maxY - userBox.minY
  );
  const minSize = canvasRect.width * 0.4; // Minimum 40% of canvas width
  
  const userShape = normalizePoints(up);
  if(userShape.variance < 1e-6) return {score: Infinity, seq: null};

  // Use the already computed star positions
  const starCanvasPts = allStarCanvasPts;
  const minDistThreshold = canvasRect.width * 0.03; // 3% of canvas width minimum separation
  const neighborCache = new Array(stars.length);
  
  // Function to calculate pattern size
  function getPatternSize(pts) {
    const box = pts.reduce((b, pt) => ({
      minX: Math.min(b.minX, pt[0]),
      maxX: Math.max(b.maxX, pt[0]),
      minY: Math.min(b.minY, pt[1]),
      maxY: Math.max(b.maxY, pt[1])
    }), { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity });
    return Math.max(box.maxX - box.minX, box.maxY - box.minY);
  }

  // For speed: build KD-like nearest neighbors with angular and distance constraints
  function neighborIndices(idx, lastPoint=null){
    const base = starCanvasPts[idx];
    const dists = [];
  const minDistThreshold = canvasRect.width * 0.03; // 3% of canvas width minimum separation
    
    for(let i=0;i<starCanvasPts.length;i++){
      if(i===idx) continue;
      const p = starCanvasPts[i];
      const dx = p[0]-base[0];
      const dy = p[1]-base[1];
      const dist = Math.sqrt(dx*dx + dy*dy);
      
      // Skip stars that are too close to the last point
      if(lastPoint) {
        const ldx = p[0]-lastPoint[0];
        const ldy = p[1]-lastPoint[1];
        const lastDist = Math.sqrt(ldx*ldx + ldy*ldy);
        if(lastDist < minDistThreshold) continue;
      }
      
      // Calculate angle if we have a previous point
      let angleScore = 0;
      if(lastPoint) {
        const prevAngle = Math.atan2(base[1]-lastPoint[1], base[0]-lastPoint[0]);
        const nextAngle = Math.atan2(p[1]-base[1], p[0]-base[0]);
        let angleDiff = Math.abs(nextAngle - prevAngle);
        if(angleDiff > Math.PI) angleDiff = 2*Math.PI - angleDiff;
        // Prefer stars that make larger angles (avoid collinear points)
        angleScore = (Math.PI - angleDiff) * 100;
      }
      
      dists.push({i, dist: dist + angleScore});
    }
    dists.sort((a,b)=>a.dist-b.dist);
    return dists.map(x=>x.i);
  }

  let best = {score: Infinity, seq: null};

  // Calculate desired pattern size (as a fraction of canvas width)
  const userPatternBox = up.reduce((box, pt) => ({
    minX: Math.min(box.minX, pt[0]),
    maxX: Math.max(box.maxX, pt[0]),
    minY: Math.min(box.minY, pt[1]),
    maxY: Math.max(box.maxY, pt[1])
  }), { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity });
  
  const targetSize = Math.max(
    canvasRect.width * 0.3,  // Minimum 30% of canvas width
    Math.max(
      userPatternBox.maxX - userPatternBox.minX,
      userPatternBox.maxY - userPatternBox.minY
    )
  );

  // Prepare seed list. If seedsLimit>0, use the top-K brightest stars as seeds to reduce search.
  const Nstars = stars.length;
  let seedIndices = Array.from({length:Nstars}, (_,i)=>i);
  if(seedsLimit>0 && seedsLimit < Nstars){
    seedIndices.sort((a,b)=> (stars[a].mag || 99) - (stars[b].mag || 99));
    seedIndices = seedIndices.slice(0, seedsLimit);
  }
  // Otherwise seedIndices stays as full range
  // If beam search is requested (opts.beam=true) use a beam search strategy which is more stable
  const useBeam = !!opts.beam;
  const beamWidth = opts.beamWidth || 60;

  if(useBeam){
    // Beam search: maintain best partial sequences by partial Procrustes distance against user prefix
    // Initial beam: single-point sequences from seeds
    let beam = [];
    const Mtarget = M;
    const userPrefixPts = (len)=> up.slice(0, len);
    // initialize beam with seeds
    for(const seed of seedIndices){
      if(performance.now()>timeLimit) break;
      const seq = [seed];
      const seqPts = seq.map(i=>starCanvasPts[i]);
      const score = procrustesDistance(seqPts, userPrefixPts(1), {targetIsNormalized:false});
      beam.push({seq, score});
    }
    // keep best
    beam.sort((a,b)=>a.score-b.score); beam = beam.slice(0, beamWidth);

    for(let depth=1; depth < Mtarget; depth++){
      if(performance.now()>timeLimit) break;
      const nextCandidates = [];
      for(const entry of beam){
        const last = entry.seq[entry.seq.length-1];
        const cand = neighborIndices(last);
        let taken = 0;
        for(let j=0;j<cand.length && taken< (branchFactor||5); j++){
          const c = cand[j];
          if(entry.seq.includes(c)) continue;
          const nextSeq = entry.seq.concat(c);
          const seqPtsPartial = nextSeq.map(i=>starCanvasPts[i]);
          const userPref = userPrefixPts(nextSeq.length);
          const partialScore = procrustesDistance(seqPtsPartial, userPref, {targetIsNormalized:false});
          // prune if worse than current best full solution
          if(best.score < Infinity && partialScore > best.score) continue;
          nextCandidates.push({seq: nextSeq, score: partialScore});
          taken++;
        }
      }
      if(nextCandidates.length===0) break;
      nextCandidates.sort((a,b)=>a.score-b.score);
      beam = nextCandidates.slice(0, Math.max(1, beamWidth));
      // if any beam reached full length evaluate full distance
      for(const e of beam){
        if(e.seq.length===Mtarget){
          const seqPts = e.seq.map(i=>starCanvasPts[i]);
          const fullDist = procrustesDistance(seqPts, up, {targetIsNormalized:true});
          if(fullDist < best.score) best = {score: fullDist, seq: e.seq.slice()};
        }
      }
    }
    return best;
  }

  // Start from each seed (but bail out if time running)
  for(let sidx=0; sidx<seedIndices.length; sidx++){
    const seed = seedIndices[sidx];
    if(performance.now()>timeLimit) break;
    // DFS stack: sequence of indices
    const stack = [[seed]];
    while(stack.length){
      if(performance.now()>timeLimit) break;
      const seq = stack.pop();
      if(seq.length===M){
        // compute distance between sequence and user pattern
        const seqPts = seq.map(i=>starCanvasPts[i]);
        const dist = procrustesDistance(seqPts, userShape.pts, {targetIsNormalized:true});
        if(dist < best.score){ best = {score:dist, seq:seq.slice()}; }
        continue;
      }
      // expand next candidates: pick nearest neighbors of last
      const last = seq[seq.length-1];
      const cand = neighborIndices(last);
      let taken = 0;
      for(let j=0;j<cand.length && taken<branchFactor; j++){
        const c = cand[j];
        if(seq.includes(c)) continue;
        // Partial pruning: quickly compute Procrustes distance for this partial sequence vs corresponding prefix of the user pattern.
        const nextSeq = seq.concat(c);
        const seqPtsPartial = nextSeq.map(i=>starCanvasPts[i]);
        const userPrefix = up.slice(0, nextSeq.length);
        const partialDist = procrustesDistance(seqPtsPartial, userPrefix, {targetIsNormalized:false});
        // If partialDist already worse than best full score, skip expanding this branch
        if(best.score < Infinity && partialDist > best.score) continue;
        stack.push(nextSeq);
        taken++;
      }
    }
  }
  return best;
}

// UI glue
matchBtn.addEventListener('click', async ()=>{
  if(drawing.length<2){ status.innerText='Draw first.'; return; }
  status.innerText=`Matching… (up to ${(MATCH_TIMEOUT/1000).toFixed(0)}s)`;
  matchInfo.innerText='Working…';
  matchBtn.disabled = true;
  matchBtn.innerText = 'Matching…';
  isMatching = true;
  let M = Number(pointsRange.value);
  // if the raw drawing has fewer sample points than M (e.g., quick taps), prefer a smaller M
  if(drawing.length > 0 && drawing.length < M){
    M = Math.max(3, Math.min(12, drawing.length));
  }
  const t0 = performance.now();

  // Create a promise that rejects after the timeout
  const timeoutPromise = new Promise((_, reject) => {
    setTimeout(() => reject(new Error('Matching timed out')), MATCH_TIMEOUT);
  });

  try{
    const seedsLimit = (stars.length > 3000) ? 800 : (stars.length > 1000 ? 500 : 0);
    const timeout = drawing.length <= 3 ? SIMPLE_MATCH_TIMEOUT : MATCH_TIMEOUT;
    // Log the user's drawing points and their normalized version
    const normalizedDrawing = normalizePoints(drawing).pts;
    logEvent('match_started', { 
      M, 
      branch: 8, 
      starsCount: stars.length, 
      drawingPoints: drawing.length, 
      seedsLimit, 
      isSimpleMatch: drawing.length <= 3,
      userPoints: drawing,  // Original drawing points
      normalizedUserPoints: normalizedDrawing  // Normalized version for comparison
    });
    
    // Race between the matching and the timeout
    const best = await Promise.race([
      matchShape(drawing, {M, branch:8, timeout, seedsLimit}),
      timeoutPromise
    ]);
    const t1 = performance.now();
    if(best.seq===null){
      status.innerText='No match found within time budget';
      matchInfo.innerText='No match.';
      drawStarMap();
      logEvent('match_failed', { reason: 'no_result_or_timeout', timeMs: Math.round(t1-t0) });
      return;
    }
    // map to stars
    const matchedStars = best.seq.map(i=>stars[i]);
    // draw
    drawStarMap(matchedStars.map(s=>s.id), matchedStars);
    status.innerText=`Done in ${(t1-t0).toFixed(0)} ms`;
    const names = matchedStars.map(s=>s.name).join(', ');
    matchInfo.innerHTML = `Score: ${best.score.toFixed(3)} — matched ${matchedStars.length} stars.<br><span class="matched-names">${names}</span>`;
    // Get matched star positions in canvas coordinates for comparison
    const canvasRect = starCanvas.getBoundingClientRect();
    const matchedPoints = best.seq.map(idx => {
      const star = stars[idx];
      return [star.x * canvasRect.width, (1-star.y) * canvasRect.height];
    });

    logEvent('match_result', { 
      score: best.score, 
      timeMs: Math.round(t1-t0), 
      M, 
      branch: 8, 
      matchedIndices: best.seq, 
      matchedNames: matchedStars.map(s=>s.name),
      matchedPoints: matchedPoints,  // Add matched star positions
      userPoints: drawing,  // Original drawing points
      normalizedUserPoints: normalizePoints(drawing).pts,  // Normalized user points
      isMirrored: best.isMirrored || false  // Track if the match was mirrored
    });
  } catch (error) {
    console.error('Matching error:', error);
    status.innerText = 'Matching failed - ' + (error.message || 'unknown error');
    matchInfo.innerText = 'No match.';
    drawStarMap();
    logEvent('match_error', { error: String(error), timeMs: Math.round(performance.now()-t0) });
  } finally {
    matchBtn.disabled = false;
    matchBtn.innerText = matchButtonLabel;
    isMatching = false;
  }
});

// initial draw canvas size
function resizeCanvases(){
  syncCanvasSizes();
  drawUserPath();
  drawStarMap();
}
window.addEventListener('resize', ()=>{ resizeCanvases(); });
// initial
setTimeout(()=>{ resizeCanvases(); }, 50);
