/* OG Studio — raymarched liquid-chrome engine (WebGL1, no libraries). */
(function () {
  'use strict';
  var VERT = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
  var FRAG = [
    'precision highp float;',
    'uniform vec2 uRes;uniform float uTime;uniform vec2 uMouse;uniform float uMorph;uniform vec2 uOff;uniform float uScale;uniform float uPulse;',
    'mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}',
    'float smin(float a,float b,float k){float h=clamp(.5+.5*(b-a)/k,0.,1.);return mix(b,a,h)-k*h*(1.-h);}',
    'float sdTorus(vec3 p,vec2 t){vec2 q=vec2(length(p.xz)-t.x,p.y);return length(q)-t.y;}',
    'float sdRBox(vec3 p,vec3 b,float r){vec3 q=abs(p)-b;return length(max(q,0.))+min(max(q.x,max(q.y,q.z)),0.)-r;}',
    // A: liquid sphere
    'float shapeA(vec3 p){float t=uTime;float d=length(p)-1.0;d+=.10*sin(p.x*3.1+t*1.3)*sin(p.y*3.4-t*1.1)*sin(p.z*3.+t*.8);d+=.025*sin(p.y*14.+t*2.)*uPulse;return d;}',
    // B: twisted torus
    'float shapeB(vec3 p){p.xz*=rot(p.y*1.5+uTime*.35);p.xy*=rot(.6);return sdTorus(p,vec2(.92,.3+.05*sin(uTime)));}',
    // C: twisted rounded cube
    'float shapeC(vec3 p){p.xy*=rot(p.z*.9+uTime*.2);return sdRBox(p,vec3(.55),.22);}',
    // D: orbiting metaballs
    'float shapeD(vec3 p){float t=uTime*.7;float d=length(p-vec3(sin(t)*.7,cos(t*1.3)*.5,sin(t*.7)*.5))-.52;',
    'd=smin(d,length(p-vec3(cos(t*1.1)*.7,sin(t*.9)*.6,cos(t*1.4)*.4))-.46,.55);',
    'd=smin(d,length(p-vec3(sin(t*1.7)*.5,-.6*cos(t),cos(t*.6)*.7))-.40,.55);',
    'd=smin(d,length(p)-.5,.6);return d;}',
    'float map(vec3 p){',
    ' p.xz*=rot(uTime*.22+uMouse.x*1.3);p.yz*=rot(uMouse.y*.7+.25*sin(uTime*.25));',
    ' float m=uMorph;float a=smoothstep(0.,1.,clamp(m,0.,1.));float b=smoothstep(0.,1.,clamp(m-1.,0.,1.));float c=smoothstep(0.,1.,clamp(m-2.,0.,1.));',
    ' float d=shapeA(p);',
    ' if(a>0.)d=mix(d,shapeB(p),a);',
    ' if(b>0.)d=mix(d,shapeC(p),b);',
    ' if(c>0.)d=mix(d,shapeD(p),c);',
    ' return d;}',
    'vec3 nrm(vec3 p){vec2 e=vec2(.0015,-.0015);return normalize(e.xyy*map(p+e.xyy)+e.yyx*map(p+e.yyx)+e.yxy*map(p+e.yxy)+e.xxx*map(p+e.xxx));}',
    'float box(vec2 q,vec2 c,vec2 h,float soft){vec2 d=abs(q-c)-h;return 1.-smoothstep(0.,soft,max(d.x,d.y));}',
    'vec3 env(vec3 rd){',
    ' float az=atan(rd.x,rd.z),el=asin(clamp(rd.y,-1.,1.));vec2 q=vec2(az,el);',
    ' float sw=sin(uTime*.25)*.25;',
    ' vec3 c=vec3(.006);',
    ' c+=vec3(.5)*smoothstep(0.,1.,el)*.35;', // soft sky
    ' c+=3.4*box(q,vec2(.75+sw,.55),vec2(.42,.3),.16);', // key softbox
    ' c+=2.2*box(q,vec2(-1.2-sw,.15),vec2(.07,.75),.06);', // left strip
    ' c+=1.5*box(q,vec2(2.1,.1),vec2(.05,.9),.05);', // rear strip
    ' c+=1.0*box(q,vec2(.0,1.25),vec2(1.6,.14),.12);', // top bar
    ' c+=1.3*smoothstep(.025,.0,abs(el+.02));', // horizon line
    ' c+=.08*smoothstep(0.,-1.,el);', // floor glow
    ' return c;}',
    'void main(){',
    ' vec2 uv=(gl_FragCoord.xy-.5*uRes)/uRes.y;vec2 c0=uOff*vec2(uRes.x/uRes.y,1.);',
    ' vec3 ro=vec3(0.,0.,4.2);vec3 rd=normalize(vec3(uv-c0,-1.9));',
    ' float s=1./max(uScale,.2);',
    ' float t=0.,d=0.,dm=1e9,tm=1.;bool hit=false;vec3 p=ro;',
    ' for(int i=0;i<80;i++){p=(ro+rd*t)*s;d=map(p)/s;if(d<dm){dm=d;tm=t;}if(d<.001){hit=true;break;}t+=d*.9;if(t>9.)break;}',
    ' float r=length(uv-c0);',
    ' vec3 col=vec3(.01)+vec3(.05)*exp(-r*2.6)+vec3(.02)*exp(-r*.8);',
    ' if(hit){',
    '  vec3 n=nrm(p);vec3 rf=reflect(rd,n);',
    '  float nv=max(dot(-rd,n),0.);float fr=pow(1.-nv,4.);',
    '  vec3 e=env(rf);',
    '  float ao=1.;{float h=.0;for(int i=1;i<=4;i++){float fi=float(i)*.08;h+=(fi-map(p+n*fi))/pow(2.,float(i));}ao=clamp(1.-h*2.,.2,1.);}',
    '  float lum=dot(e,vec3(.333));',
    '  col=vec3(lum)*(.28+.9*fr+.35*nv)*ao;',
    '  col+=vec3(1.)*fr*.55*smoothstep(.1,1.,env(refract(rd,n,.9)).x);',
    '  col+=vec3(.0)+vec3(1.)*pow(max(dot(rf,normalize(vec3(.7,.5,.5))),0.),120.)*.9;',
    ' } else {',
    '  float px=tm/(1.9*uRes.y);float edge=clamp(1.-dm/(px*1.5),0.,1.);',
    '  col=mix(col,vec3(.55),edge*.7);',
    ' }',
    ' col=col/(1.+col*.9);col=pow(col,vec3(.78));',
    ' float g=fract(sin(dot(gl_FragCoord.xy+fract(uTime)*60.,vec2(12.9898,78.233)))*43758.5453);',
    ' col+=(g-.5)*.04;',
    ' col*=1.-.6*smoothstep(.5,1.2,length(uv));',
    ' gl_FragColor=vec4(col,1.);}',
  ].join('\n');

  function OGGL(canvas) {
    var gl = canvas.getContext('webgl', {
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    if (!gl) return null;
    function sh(type, src) {
      var s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        console.warn(gl.getShaderInfoLog(s));
        return null;
      }
      return s;
    }
    var vs = sh(gl.VERTEX_SHADER, VERT),
      fs = sh(gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) return null;
    var pr = gl.createProgram();
    gl.attachShader(pr, vs);
    gl.attachShader(pr, fs);
    gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return null;
    gl.useProgram(pr);
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    var loc = gl.getAttribLocation(pr, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    var U = {};
    ['uRes', 'uTime', 'uMouse', 'uMorph', 'uOff', 'uScale', 'uPulse'].forEach(function (n) {
      U[n] = gl.getUniformLocation(pr, n);
    });

    var st = {
      morph: 0,
      tMorph: 0,
      off: [0, 0],
      tOff: [0, 0],
      scale: 1,
      tScale: 1,
      mouse: [0, 0],
      tMouse: [0, 0],
      pulse: 0,
    };
    var quality =
      Math.min(window.devicePixelRatio || 1, 1.5) * (window.innerWidth < 700 ? 0.6 : 0.85);
    var running = true,
      visible = true,
      last = performance.now(),
      slow = 0,
      t0 = performance.now(),
      frames = 0;
    var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

    function resize() {
      var w = Math.max(2, Math.floor(canvas.clientWidth * quality)),
        h = Math.max(2, Math.floor(canvas.clientHeight * quality));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
    }
    function lerp(a, b, k) {
      return a + (b - a) * k;
    }
    function frame(now) {
      if (!running) return;
      requestAnimationFrame(frame);
      if (!visible || document.hidden) return;
      var dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      // adaptive resolution: keep ~45fps+
      frames++;
      if (frames > 20) {
        if (dt > 0.026) slow++;
        else slow = Math.max(0, slow - 1);
        if (slow > 12 && quality > 0.55) {
          quality *= 0.85;
          slow = 0;
          resize();
        }
      }
      var k = 1 - Math.pow(0.0006, dt);
      st.morph = lerp(st.morph, st.tMorph, k * 0.9);
      st.off[0] = lerp(st.off[0], st.tOff[0], k * 0.8);
      st.off[1] = lerp(st.off[1], st.tOff[1], k * 0.8);
      st.scale = lerp(st.scale, st.tScale, k * 0.8);
      st.mouse[0] = lerp(st.mouse[0], st.tMouse[0], k * 0.6);
      st.mouse[1] = lerp(st.mouse[1], st.tMouse[1], k * 0.6);
      st.pulse = lerp(st.pulse, 0, k * 0.5);
      resize();
      gl.uniform2f(U.uRes, canvas.width, canvas.height);
      gl.uniform1f(U.uTime, reduce ? 4 : (now - t0) / 1000);
      gl.uniform2f(U.uMouse, st.mouse[0], st.mouse[1]);
      gl.uniform1f(U.uMorph, st.morph);
      gl.uniform2f(U.uOff, st.off[0], st.off[1]);
      gl.uniform1f(U.uScale, st.scale);
      gl.uniform1f(U.uPulse, st.pulse);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    new IntersectionObserver(function (e) {
      visible = e[0].isIntersecting;
    }).observe(canvas);
    canvas.addEventListener('webglcontextlost', function (e) {
      e.preventDefault();
      running = false;
      document.documentElement.classList.add('no-gl');
    });
    resize();
    requestAnimationFrame(frame);
    return {
      set: function (o) {
        if (o.morph !== undefined) st.tMorph = o.morph;
        if (o.off) st.tOff = o.off;
        if (o.scale !== undefined) st.tScale = o.scale;
        if (o.mouse) st.tMouse = o.mouse;
        if (o.pulse) st.pulse = o.pulse;
      },
      snap: function () {
        st.morph = st.tMorph;
        st.off = st.tOff.slice();
        st.scale = st.tScale;
      },
    };
  }
  window.OGGL = OGGL;
})();
