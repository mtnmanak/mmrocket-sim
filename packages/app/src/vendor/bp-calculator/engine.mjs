// COPY of src/engine.js from the BP Calculator v2.31.0 (commit c01db1c09fce82d7cb9594bec489479850c58ca9). DO NOT EDIT.
// Written by packages/app/scripts/sync-bp-engine.mjs; the body between the marks is unchanged.
// The author of the BP Calculator (Mountain Man Rockets) licenses this copy under the app's own
// licence, GPL-3.0-or-later (27 December 2026). The model is Thomas B. Fetter's (NAR 15551),
// "Using Black Powder for Parachute Deployment", NARCON 2025.
/* bp-engine:start */
// ===== Fetter enhanced-combustion engine =====
// Pure physics + model data. No DOM access; safe to require() in Node for tests.

// Fetter enhanced combustion model (Chevreuil's equation), SI internally
var R = 8.314, M_GAS = 67.623, M_AIR = 29.119;
var DH_SPECIFIC = 94611/45.082;     // J/g
var CV_AIR = 718.167, CV_CP = 673.231;
var IN3_M3 = 1.6387064e-5, PSI_PA = 6894.757;
var QPI = Math.PI/4;
var G_ACCEL = 32.174;               // ft/s^2 (lbf -> poundal)
var K_CLASSIC = 454/(22.16*3307*12);
var P_SEA = 14.696;                 // psia

// Shot-to-shot spread Fetter measured over 7 identical 0.5 g firings (paper §7,
// sigma 4.04 psi on a 28.49 psi mean). Reported so the safety factor reads as a
// covered quantity rather than a magic number.
var PRESSURE_SIGMA = 0.14;

// Low-pressure calibration point for heatEfficiency() below: paper Table 12-1.
var ALT_P_LO = 3.3, ALT_ETA_LO = 0.478;

// Ambient pressure at ~20,000 ft, where Fetter's spreadsheet stops claiming
// applicability. Between here and ALT_P_LO (~36,000 ft, where he measured a
// chute-filled tube making barely more than moles-only pressure) the sizing
// blends from the heat model to moles-only. Below 20k the heat model still has
// his sea-level validation behind it, so nothing is added there.
var ALT_FLOOR_P = 6.75;

var PIN_TYPES = {
  '2-56':  {label:'#2-56 nylon',  f:31},
  '4-40':  {label:'#4-40 nylon',  f:50},
  '6-32':  {label:'#6-32 nylon',  f:75},
  '8-32':  {label:'#8-32 nylon',  f:119},
  'styrene':{label:'1/16" styrene rod', f:12},
  'styrene18':{label:'1/8" styrene rod', f:45},
  'custom':{label:'custom', f:30}
};

// ===================== physics =====================
function area(d){ return QPI*d*d; }
function vol(d,l){ return area(d)*l; }
function FtoK(f){ return (f-32)*5/9 + 273.15; }
function A_high(Pf){ return 0.951*(1-Math.exp(-4.491*Pf)); }   // Fetter's absorption (chute against charge)
function A_low(Pf){ return 1.174*(1-Math.exp(-1.614*Pf)); }    // optional: chute loose & far

// Fraction of the combustion heat that actually ends up raising gas temperature.
//
// At sea level this is 1 and the model is exactly Fetter's. It falls with ambient
// pressure because the exothermic contribution collapses in thin air: at 3.3 psia
// (~36k ft) he measured 10.21 psi from 0.5 g in the 150 in3 chamber where the
// undamped model predicts ~20 psi, and with a parachute filling the tube barely
// more than the moles-of-gas-alone pressure (paper §11-12, Table 12-1). Feeding
// the full heat term at altitude is the one place this tool was optimistic —
// roughly 2x — which under-sizes the charge exactly where a failure is least
// recoverable.
//
// Calibrated to those two points and linear in ambient pressure between them.
// PROVISIONAL: two data points, and Fetter states his model "is not a good
// predictor at low ambient pressure" and is not intended above ~20k ft. Sizing
// here is a floor to ground test against, not a number to trust.
function heatEfficiency(Patm_psi){
  var e = ALT_ETA_LO + (1-ALT_ETA_LO)*(Patm_psi-ALT_P_LO)/(P_SEA-ALT_P_LO);
  return Math.max(ALT_ETA_LO, Math.min(1, e));
}

// peak gauge pressure (psi) from charge (g) — Fetter enhanced direct model
function pDirect(mBP, Vin3, Patm_psi, Tamb_K, A){
  var V = Vin3*IN3_M3, Patm = Patm_psi*PSI_PA;
  var n_air = Patm*V/(R*Tamb_K);
  var m_air = n_air*M_AIR;
  var n_gas = mBP/M_GAS;
  var Q = mBP*DH_SPECIFIC;
  var Ctot = CV_AIR*(m_air/1000) + CV_CP*(mBP/1000);
  var Tmix = Tamb_K + Q*(1-A)*heatEfficiency(Patm_psi)/Ctot;
  var Pabs = (n_gas+n_air)*R*Tmix/V;
  return (Pabs-Patm)/PSI_PA;
}
function solveMass(pFn, target){
  if(!(target>0)) return 0;
  var lo=1e-5, hi=400;
  // pFn is monotonic in mass, so pFn(hi) is the most this bracket can make. If the
  // target is beyond it the answer is not ~400 g — it is "no solution in range".
  // Returning NaN (rendered as "beyond model range") beats a fabricated 399.99 g.
  var top=pFn(hi);
  if(!isFinite(top) || top<target) return NaN;
  for(var i=0;i<200;i++){ var mid=(lo+hi)/2; if(pFn(mid)<target) lo=mid; else hi=mid; }
  return (lo+hi)/2;
}
function pAtmFromAlt(ft){
  if(ft<=0) return 14.696;
  if(ft<=36089) return 14.696*Math.pow(1-6.8753e-6*ft,5.2559);
  var p11 = 14.696*Math.pow(1-6.8753e-6*36089,5.2559);
  return p11*Math.exp(-(ft-36089)/20806);
}

function pinTotal(S){ return S.pins.reduce(function(s,p){ return s + (p.count*p.f); }, 0); }

// ----- average rocket / nose-cone weights by airframe (user's build data) -----
// [inner diameter (in), total rocket mass (lb), nose-cone mass (lb)], ascending.
// Source: builder's averaged data; sizes between points are interpolated (log-log).
var WEIGHT_DATA = [
  [1.145,  1.2,  0.12],   // 29 mm
  [1.520,  2.0,  0.33],   // 38 mm
  [3.900, 15.0,  2.0 ],   // 4 in
  [6.000, 45.0,  6.0 ],   // 6 in
  [7.815, 60.0, 13.0 ],   // 8 in
  [8.780, 70.0, 16.0 ],   // 9 in
  [11.80,150.0, 25.0 ]    // 12 in
];
function interpWeights(d){
  var D=WEIGHT_DATA, i;
  function ll(x,x1,y1,x2,y2){
    if(y1<=0||y2<=0||x1<=0||x2<=0||x<=0) return y1+(y2-y1)*(x-x1)/(x2-x1);
    return y1*Math.pow(x/x1, Math.log(y2/y1)/Math.log(x2/x1));   // power-law (log-log) interp
  }
  if(d<=D[0][0]) i=0;
  else if(d>=D[D.length-1][0]) i=D.length-2;
  else { for(i=0;i<D.length-1;i++){ if(d<=D[i+1][0]) break; } }
  var a=D[i], b=D[i+1];
  var mr=Math.max(0.5, Math.round(ll(d,a[0],a[1],b[0],b[1])*10)/10);
  var nose=Math.max(0.05, Math.round(ll(d,a[0],a[2],b[0],b[2])*20)/20);
  return {mr:mr, nose:nose};
}

// ----- ejection-velocity helpers & safety-factor auto-tune -----
var VEL_LO = 20, VEL_HI = 50, SF_FLOOR = 0.40, SF_CEIL = 1.50;
// Auto-tune target velocity, eased DOWN for heavier nosecones (Fetter: a heavier rocket
// is fine at a lower velocity because of greater momentum). Energy-style scaling
// v ~ 1/sqrt(nose mass), referenced to ~35 ft/s at 1 lb, clamped inside the energetic band.
var V_REF = 35, M_REF = 1.0, V_TMIN = 22, V_TMAX = 42;
function autoTarget(S){
  if(!(S.nose>0)) return V_REF;
  return Math.max(V_TMIN, Math.min(V_TMAX, V_REF*Math.sqrt(M_REF/S.nose)));
}
function velFactor(S){
  if(!(S.nose>0 && S.mr>S.nose)) return NaN;
  var knc=(S.mr-S.nose)/S.nose;
  return Math.sqrt(knc/(knc+1)) + Math.sqrt(1/(knc*(knc+1)));
}
// Reference shoulder used by the auto-tune SERVO only (NOT the displayed velocity).
// The charge must never move when the user edits the shoulder (Fetter's mBP has no
// shoulder term). So auto-tune evaluates velocity at the standard 0.75-caliber shoulder
// instead of the live value; the shoulder field still drives the displayed vnc diagnostic.
function refShoulder(S){ return S.dia*0.75; }
// Forward form of the servo velocity. The UI only needs the inverse (sfForVel),
// but keeping this makes the inverse checkable: sfForVel(S, velAtSF(S, sf)) === sf.
function velAtSF(S, sf){
  var f=velFactor(S); if(isNaN(f)) return NaN;
  var Freq=(pinTotal(S)+S.nosefric)*(1+sf);
  var arg=2*(Freq-S.nosefric)*G_ACCEL*(refShoulder(S)/12)/S.nose;
  return arg>0 ? f*Math.sqrt(arg) : 0;
}
function sfForVel(S, v){
  var f=velFactor(S); if(isNaN(f)) return null;
  var C=f*f*2*G_ACCEL*(refShoulder(S)/12)/S.nose, base=pinTotal(S)+S.nosefric;
  if(!(C>0) || !(base>0)) return null;
  return ((v*v/C)+S.nosefric)/base - 1;
}

// ===================== core compute (Fetter) =====================
function compute(S){
  var d=S.dia, l=S.len, A=area(d), Vgeo=vol(d,l);
  var Tamb=FtoK(S.ambF);
  var Patm=S.useAlt ? pAtmFromAlt(S.alt) : 14.696;
  var piston=(S.method==='piston'), head=(S.deployLoc==='head');

  // Fetter sizes against the full geometric bay volume; packing is handled by absorption only
  var Vused = Vgeo;

  var Fshear = pinTotal(S);         // lbf
  var Ffrict = S.nosefric;          // lbf
  var SF = S.emargin/100;           // safety factor

  var Freq, Ptarget;
  if(S.target==='force'){
    Freq = (Fshear + Ffrict)*(1+SF);
    Ptarget = Freq / A;
  } else {
    Ptarget = S.psi;
    Freq = Ptarget * A;
  }

  var Aabs = piston ? S.pistonAbs : A_high(S.pack);  // Fetter uses the high-absorption curve

  // Solve for the powder that reaches a target pressure. At altitude with laundry
  // in the bay, heatEfficiency() alone still leaves the model optimistic: Fetter
  // measured essentially the moles-of-gas-alone pressure once a chute filled the
  // tube at 3.3 psia. His stated prescription for high flights is to size so the
  // added gas alone makes the pressure, so that becomes a floor here. A piston
  // keeps the gas away from the laundry, so the floor does not apply to it.
  // Weight of that moles-only endpoint: nothing below 20k ft, fully governing by
  // the ~36k ft point he actually measured, linear in ambient pressure between.
  var directAltBlend = S.useAlt
    ? Math.max(0, Math.min(1, (ALT_FLOOR_P - Patm)/(ALT_FLOOR_P - ALT_P_LO)))
    : 0;
  var altBlend = piston ? 0 : directAltBlend;
  function solveCharge(Ptgt, absorption, isPiston){
    var m = solveMass(function(x){return pDirect(x,Vused,Patm,Tamb,absorption);}, Ptgt);
    if(!isPiston && directAltBlend > 0){
      var mMoles = solveMass(function(x){return pDirect(x,Vused,Patm,Tamb,1);}, Ptgt);
      // A required endpoint outside the solver bracket is an unresolved charge,
      // including during the blend. Let the UI's nonfinite-charge warning handle it.
      if(!isFinite(mMoles)) return NaN;
      if(mMoles > m) return m + directAltBlend*(mMoles - m);
    }
    return m;
  }

  var chargeHeated = solveMass(function(x){return pDirect(x,Vused,Patm,Tamb,Aabs);}, Ptarget);
  var charge = solveCharge(Ptarget, Aabs, piston);
  var altGoverned = charge > chargeHeated*1.001;

  // optional loose-chute sensitivity (smaller charge)
  var chargeLoose = (S.useBand && !piston)
    ? solveCharge(Ptarget, A_low(S.pack), false)
    : charge;

  // ejection (separation) velocity diagnostic — does NOT affect the charge.
  // The force accelerates the payload over the distance it acts: the nose-cone
  // shoulder overlap for a direct deploy, or the piston's travel (stroke) when a
  // piston is doing the pushing. Uses the live value so the readout responds to
  // the field; the auto-tune servo keeps its own fixed reference (refShoulder),
  // so neither shoulder nor stroke can move the charge.
  var accelDist = piston ? S.stroke : S.shoulder;
  var vnc = NaN, knc = NaN;
  if(S.nose>0 && S.mr>S.nose){
    knc = (S.mr - S.nose)/S.nose;
    var factor = Math.sqrt(knc/(knc+1)) + Math.sqrt(1/(knc*(knc+1)));
    var varg = 2*(Freq - Ffrict)*G_ACCEL*(accelDist/12)/S.nose;
    vnc = varg > 0 ? factor * Math.sqrt(varg) : 0;
  }

  var Ppeak = pDirect(charge, Vused, Patm, Tamb, Aabs);
  var flight = charge*(1+S.margin/100);

  // The charge at Fetter's baseline 40% safety factor — his "energetic" charge,
  // and the reference his airframe upper-limit tests are expressed against
  // (paper §15: unglassed phenolic undamaged at 1.32x and 1.58x, split at 2.1x).
  // Recompute whenever SF differs from the 40% baseline in EITHER direction: a
  // sub-40% drag would otherwise leave charge40 == charge and the margin gauge
  // would mislabel a below-energetic charge as "1.0x the energetic charge".
  var charge40 = charge;
  if(S.target==='force' && SF !== SF_FLOOR){
    charge40 = solveCharge((Fshear + Ffrict)*(1+SF_FLOOR)/A, Aabs, piston);
  }
  var overCharge = !isFinite(charge40) ? NaN : (charge40 > 0 ? flight/charge40 : 1);

  // piston extras
  var spike=0, directCharge=charge;
  if(piston){
    var Vgap=A*Math.max(0.5,0.25*d);
    spike=pDirect(charge,Vgap,Patm,Tamb,S.pistonAbs);
    directCharge=solveCharge(Ptarget, A_high(S.pack), false);
  }

  var classic15 = K_CLASSIC*15*Vgeo;
  var rot = d*d*l*0.006;

  return {A:A, Vgeo:Vgeo, Vused:Vused, piston:piston, head:head,
          Fshear:Fshear, Ffrict:Ffrict, SF:SF, Freq:Freq, Ptarget:Ptarget, Aabs:Aabs,
          charge:charge, chargeLoose:chargeLoose, vnc:vnc, knc:knc, Ppeak:Ppeak, flight:flight,
          charge40:charge40, overCharge:overCharge, eta:heatEfficiency(Patm),
          chargeHeated:chargeHeated, altGoverned:altGoverned, altBlend:altBlend,
          spike:spike, directCharge:directCharge, classic15:classic15, rot:rot, Patm:Patm, Tamb:Tamb};
}
/* bp-engine:end */
export { compute, PIN_TYPES, K_CLASSIC, P_SEA, ALT_FLOOR_P, SF_FLOOR };
