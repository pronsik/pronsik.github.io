<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>XO</title>
<style>
html,body{margin:0;background:transparent;overflow:hidden}
#board{display:grid;grid-template-columns:repeat(3,190px);grid-template-rows:repeat(3,190px);gap:10px;padding:10px}
.c{background:rgba(0,0,0,.45);border-radius:14px;display:flex;align-items:center;justify-content:center;font:bold 130px Arial,sans-serif;cursor:pointer;user-select:none;color:#fff;text-shadow:0 0 12px #000}
.c.X{color:#ff5a5a}.c.O{color:#5ac8ff}.c.win{background:rgba(255,215,0,.55)}
</style></head><body><div id="board"></div>
<script>
let b,turn,over,hist,first='X';const L=[[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
const bd=document.getElementById('board');
for(let i=0;i<9;i++){const d=document.createElement('div');d.className='c';d.id='c'+i;d.onclick=()=>play(i);bd.appendChild(d)}
function draw(){for(let i=0;i<9;i++){const d=document.getElementById('c'+i);d.className='c'+(b[i]?' '+b[i]:'');d.textContent=b[i]}}
function reset(){b=Array(9).fill('');turn=first;over=false;hist=[];draw()}
function play(i){if(over){reset();return}if(b[i])return;b[i]=turn;hist.push(i);draw();
for(const l of L){if(l.every(k=>b[k]==turn)){over=true;l.forEach(k=>document.getElementById('c'+k).classList.add('win'));return}}
if(b.every(x=>x)){over=true;return}turn=turn=='X'?'O':'X'}
function undo(){if(!hist.length)return;b[hist.pop()]='';over=false;turn=hist.length%2?(first=='X'?'O':'X'):first;draw()}
document.addEventListener('keydown',e=>{const k=e.key.toLowerCase();if(k=='r')reset();if(k=='u')undo();if(k=='x'){first=first=='X'?'O':'X';reset()}});
document.addEventListener('contextmenu',e=>{e.preventDefault();reset()});
reset();
</script></body></html>
