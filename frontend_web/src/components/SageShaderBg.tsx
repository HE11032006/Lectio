import { useEffect, useRef } from "react";

declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    THREE?: any;
  }
}

/**
 * Exact Sage & Paper WebGL noise shader from Stitch.
 * `animated = true` for the Welcome screen; `animated = false` for subtle static screens.
 */
export function SageShaderBg({ animated = false }: { animated?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const THREE = window.THREE;
    if (!canvas || !THREE) return;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let renderer: any;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        powerPreference: "high-performance",
      });
    } catch {
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);

    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const isDark = () => document.documentElement.classList.contains("dark");
    const getPalette = () =>
      isDark()
        ? {
            base: "#111916",
            c1: "#16221E",
            c2: "#1A2924",
            c3: "#1E302A",
          }
        : {
            base: "#F6F7F4",
            c1: "#CBD5C0",
            c2: "#A7BEB3",
            c3: "#8FA99F",
          };

    const initialPalette = getPalette();
    const uniforms = {
      u_time: { value: animated ? 3.1 : 1.4 },
      u_resolution: { value: new THREE.Vector2(window.innerWidth, window.innerHeight) },
      u_mouse: { value: new THREE.Vector2(0.5, 0.5) },
      u_base: { value: new THREE.Color(initialPalette.base) },
      u_color1: { value: new THREE.Color(initialPalette.c1) },
      u_color2: { value: new THREE.Color(initialPalette.c2) },
      u_color3: { value: new THREE.Color(initialPalette.c3) },
    };

    const vertexShader = `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position, 1.0);
      }
    `;

    const fragmentShader = animated
      ? `
      precision highp float;
      varying vec2 vUv;
      uniform float u_time;
      uniform vec2 u_resolution;
      uniform vec2 u_mouse;
      uniform vec3 u_base;
      uniform vec3 u_color1;
      uniform vec3 u_color2;
      uniform vec3 u_color3;

      vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
      vec2 mod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
      vec3 permute(vec3 x) { return mod289(((x * 34.0) + 1.0) * x); }

      float snoise(vec2 v) {
        const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
        vec2 i  = floor(v + dot(v, C.yy));
        vec2 x0 = v - i + dot(i, C.xx);
        vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
        vec4 x12 = x0.xyxy + C.xxzz;
        x12.xy -= i1;
        i = mod289(i);
        vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
        vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
        m = m * m;
        m = m * m;
        vec3 x = 2.0 * fract(p * C.www) - 1.0;
        vec3 h = abs(x) - 0.5;
        vec3 ox = floor(x + 0.5);
        vec3 a0 = x - ox;
        m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
        vec3 g;
        g.x  = a0.x  * x0.x  + h.x  * x0.y;
        g.yz = a0.yz * x12.xz + h.yz * x12.yw;
        return 130.0 * dot(m, g);
      }

      float fbm(vec2 p) {
        float f = 0.0;
        f += 0.5000 * snoise(p); p *= 2.02;
        f += 0.2500 * snoise(p); p *= 2.03;
        f += 0.1250 * snoise(p); p *= 2.01;
        return f;
      }

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      void main() {
        vec2 aspect = vec2(u_resolution.x / max(u_resolution.y, 1.0), 1.0);
        vec2 uv = (vUv - 0.5) * aspect;
        vec2 mouseOffset = (u_mouse - 0.5) * 0.10;

        float t = u_time * 0.14;
        vec2 q = vec2(
          fbm(uv * 1.35 + vec2(1.2, t * 0.5) + mouseOffset),
          fbm(uv * 1.35 + vec2(5.1, -t * 0.4))
        );

        float n1 = fbm(uv * 1.70 + 1.45 * q + vec2(t * 0.35, 1.9));
        float n2 = fbm(uv * 2.05 - 1.25 * q + vec2(-t * 0.30, 0.8));

        float w1 = smoothstep(-0.34, 0.72, n1);
        float w2 = smoothstep(-0.24, 0.78, n2);
        float w3 = smoothstep(-0.18, 0.82, n1 * 0.55 + n2 * 0.60);

        vec3 grad = mix(u_base, mix(u_base, u_color1, 0.55), w1);
        grad = mix(grad, mix(u_base, u_color2, 0.46), w2 * 0.80);
        grad = mix(grad, mix(u_base, u_color3, 0.38), w3 * 0.60);

        float dist = length(uv);
        float edgeGlow = smoothstep(0.18, 0.92, dist);
        vec3 col = mix(mix(u_base, grad, 0.50), grad, edgeGlow);

        float grain = (hash(gl_FragCoord.xy + fract(u_time) * 100.0) - 0.5) * 0.028;
        col = clamp(col + grain, 0.0, 1.0);

        gl_FragColor = vec4(col, 1.0);
      }
    `
      : `
      precision highp float;
      varying vec2 vUv;
      uniform float u_time;
      uniform vec2 u_resolution;
      uniform vec3 u_base;
      uniform vec3 u_color1;
      uniform vec3 u_color2;
      uniform vec3 u_color3;

      vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
      vec2 mod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
      vec3 permute(vec3 x) { return mod289(((x * 34.0) + 1.0) * x); }

      float snoise(vec2 v) {
        const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
        vec2 i  = floor(v + dot(v, C.yy));
        vec2 x0 = v - i + dot(i, C.xx);
        vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
        vec4 x12 = x0.xyxy + C.xxzz;
        x12.xy -= i1;
        i = mod289(i);
        vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
        vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
        m = m * m;
        m = m * m;
        vec3 x = 2.0 * fract(p * C.www) - 1.0;
        vec3 h = abs(x) - 0.5;
        vec3 ox = floor(x + 0.5);
        vec3 a0 = x - ox;
        m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
        vec3 g;
        g.x  = a0.x  * x0.x  + h.x  * x0.y;
        g.yz = a0.yz * x12.xz + h.yz * x12.yw;
        return 130.0 * dot(m, g);
      }

      float fbm(vec2 p) {
        float f = 0.0;
        f += 0.5000 * snoise(p); p *= 2.02;
        f += 0.2500 * snoise(p); p *= 2.03;
        f += 0.1250 * snoise(p); p *= 2.01;
        return f;
      }

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      void main() {
        vec2 aspect = vec2(u_resolution.x / max(u_resolution.y, 1.0), 1.0);
        vec2 uv = (vUv - 0.5) * aspect;
        float n1 = fbm(uv * 1.45 + vec2(1.2, 1.9));
        float n2 = fbm(uv * 1.85 + vec2(-0.8, 0.8));

        float w1 = smoothstep(-0.35, 0.75, n1);
        float w2 = smoothstep(-0.25, 0.80, n2);

        vec3 grad = mix(u_base, mix(u_base, u_color1, 0.24), w1);
        grad = mix(grad, mix(u_base, u_color2, 0.20), w2 * 0.7);
        grad = mix(grad, mix(u_base, u_color3, 0.16), w1 * w2 * 0.5);

        float grain = (hash(gl_FragCoord.xy) - 0.5) * 0.018;
        gl_FragColor = vec4(clamp(grad + grain, 0.0, 1.0), 1.0);
      }
    `;

    const geometry = new THREE.PlaneGeometry(2, 2);
    const material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader,
      fragmentShader,
      depthWrite: false,
      depthTest: false,
    });
    const mesh = new THREE.Mesh(geometry, material);
    scene.add(mesh);

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const w = rect.width || window.innerWidth || 1280;
      const h = rect.height || window.innerHeight || 800;
      renderer.setSize(w, h, false);
      uniforms.u_resolution.value.set(w, h);
      renderer.render(scene, camera);
    };

    resize();
    window.addEventListener("resize", resize);

    let rafId: number | null = null;
    const prefersReduced =
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const onPointerMove = (e: PointerEvent) => {
      uniforms.u_mouse.value.x = e.clientX / Math.max(window.innerWidth, 1);
      uniforms.u_mouse.value.y = 1.0 - e.clientY / Math.max(window.innerHeight, 1);
    };

    if (animated) {
      window.addEventListener("pointermove", onPointerMove, { passive: true });
      const animate = () => {
        uniforms.u_time.value += 0.005;
        renderer.render(scene, camera);
        rafId = requestAnimationFrame(animate);
      };
      if (!prefersReduced) {
        rafId = requestAnimationFrame(animate);
      }
    }

    const themeObserver = new MutationObserver(() => {
      const next = getPalette();
      uniforms.u_base.value.set(next.base);
      uniforms.u_color1.value.set(next.c1);
      uniforms.u_color2.value.set(next.c2);
      uniforms.u_color3.value.set(next.c3);
      renderer.render(scene, camera);
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    return () => {
      themeObserver.disconnect();
      window.removeEventListener("resize", resize);
      if (animated) {
        window.removeEventListener("pointermove", onPointerMove);
      }
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
      geometry.dispose();
      material.dispose();
      renderer.dispose();
    };
  }, [animated]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none select-none absolute inset-0 w-full h-full"
    />
  );
}
