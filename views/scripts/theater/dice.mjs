import { labelText } from './locale.mjs';
// The visible face is selected by the stored result. Animation changes orientation only.
export const materials = [
    [labelText('紫晶'), 'Amethyst', '#341263', '#c69cff', '#fff6ff', 'crystal'],
    [labelText('琥珀'), 'Amber', '#823506', '#ffca53', '#fff7ce', 'crystal'],
    [labelText('翡翠'), 'Jade', '#075239', '#5bdaa8', '#f9ffdc', 'vein'],
    [labelText('冰川'), 'Glacier', '#16598c', '#9fe8ff', '#fff', 'crystal'],
    [labelText('黑曜'), 'Obsidian', '#151628', '#68637b', '#ffda8b', 'metal'],
    [labelText('星海'), 'Cosmos', '#191344', '#7567d4', '#fff', 'stars'],
    [labelText('赤銅'), 'Copper', '#692122', '#f5a378', '#fff4db', 'metal'],
    [labelText('白瓷'), 'Porcelain', '#8e9bb4', '#faf8f2', '#172b4b', 'vein'],
    [labelText('薔薇'), 'Rose', '#862759', '#ff9cbb', '#fff', 'stars'],
    [labelText('熔岩'), 'Lava', '#481322', '#e85417', '#ffe557', 'vein'],
];
const add = (a, b) => a.map((v, i) => v + b[i]);
const scale = (a, t) => a.map((v) => v * t);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => scale(a, 1 / Math.hypot(...a));
const tangent = (n) => unit(cross(Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], n));
const range = (n, cb) => Array.from({ length: n }, (_, i) => cb(i));
const ring = (i, n, z) => [Math.cos((i * 2 * Math.PI) / n), Math.sin((i * 2 * Math.PI) / n), z];
const poles = [
    [0, 0, 1],
    [0, 0, -1],
];
function normals(n) {
    const cube = range(8, (i) => [i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1]);
    if (n === 2) return [...poles, ...range(32, (i) => ring(i, 32, 0))];
    if (n === 3) return [...range(3, (i) => ring(i, 3, 0)), ...poles];
    if (n === 4) return cube.filter((p) => p[0] * p[1] * p[2] === 1);
    if (n === 6) return [...poles, [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]];
    if (n === 8) return cube;
    if (n === 10) return range(10, (i) => ring(i, 10, i % 2 ? 0.68 : -0.68));
    if (n === 12 || n === 20) {
        const phi = (1 + Math.sqrt(5)) / 2;
        const points = n === 20 ? [...cube] : [];
        for (const u of [-1, 1])
            for (const v of [-1, 1]) {
                const a = n === 20 ? u / phi : u,
                    b = v * phi;
                points.push([0, a, b], [a, b, 0], [b, 0, a]);
            }
        return points;
    }
    return range(n, (i) => {
        const y = 1 - (2 * i + 1) / n,
            r = Math.sqrt(1 - y * y),
            a = Math.PI * (3 - Math.sqrt(5)) * i;
        return [r * Math.cos(a), y, r * Math.sin(a)];
    });
}
// Intersect each face plane with the half-spaces of the other faces.
function clip(poly, normal, distance) {
    const out = [];
    for (let i = 0; i < poly.length; i++) {
        const a = poly[i],
            b = poly[(i + 1) % poly.length];
        const da = dot(a, normal) - distance,
            db = dot(b, normal) - distance;
        if (da <= 1e-9) out.push(a);
        if (da * db < 0 && Math.abs(da) > 1e-9 && Math.abs(db) > 1e-9) {
            const t = da / (da - db);
            out.push(add(scale(a, 1 - t), scale(b, t)));
        }
    }
    return out;
}
const meshes = new Map();
export function geometry(n) {
    if (!Number.isInteger(n) || n < 2 || n > 100) throw new RangeError('D2–D100');
    if (meshes.has(n)) return meshes.get(n);
    const ns = normals(n).map(unit);
    const distance = (i) => (n === 2 && i < 2 ? 0.16 : 1);
    const faces = ns.map((normal, i) => {
        const u = tangent(normal),
            v = cross(normal, u),
            o = scale(normal, distance(i));
        let poly = [
            [-8, -8],
            [8, -8],
            [8, 8],
            [-8, 8],
        ].map(([x, y]) => add(o, add(scale(u, x), scale(v, y))));
        for (const [j, other] of ns.entries()) if (j !== i) poly = clip(poly, other, distance(j));
        return { normal, poly, value: i < n ? i + 1 : null };
    });
    const radius = Math.max(...faces.flatMap((f) => f.poly.map((p) => Math.hypot(...p))));
    for (const f of faces) f.poly = f.poly.map((p) => scale(p, 1 / radius));
    meshes.set(n, faces);
    return faces;
}
export function drawDie(ctx, x, y, r, sides, value, style = 0, spin = 0) {
    if (
        !Number.isInteger(sides) ||
        sides < 2 ||
        sides > 100 ||
        !Number.isInteger(value) ||
        value < 1 ||
        value > sides
    )
        return;
    const [dark, bright, ink, pattern] = (materials[style] || materials[0]).slice(2);
    const faces = geometry(sides),
        z = faces[value - 1].normal,
        u = tangent(z),
        v = cross(z, u);
    const tilt = (sides === 4 ? 0.42 : 0.28) + spin;
    function rotate(p) {
        const a = dot(u, p),
            b = -dot(v, p),
            c = dot(z, p);
        const xx = a * Math.cos(tilt) - c * Math.sin(tilt),
            zz = a * Math.sin(tilt) + c * Math.cos(tilt);
        return [xx, b * 0.98 - zz * 0.2, zz * 0.98 + b * 0.2];
    }
    ctx.save();
    ctx.translate(x, y);
    let front;
    for (const face of faces) {
        const [nx, ny, nz] = rotate(face.normal);
        if (nz <= 0) continue;
        const p = face.poly.map(rotate);
        const cx = (p.reduce((a, b) => a + b[0], 0) * r) / p.length,
            cy = (p.reduce((a, b) => a + b[1], 0) * r) / p.length;
        ctx.save();
        ctx.beginPath();
        for (const [px, py] of p) ctx.lineTo(px * r, py * r);
        ctx.closePath();
        const g = ctx.createLinearGradient(-r, -r, r, r);
        g.addColorStop(0, bright);
        g.addColorStop(0.5, dark);
        if (pattern === 'metal') g.addColorStop(0.6, bright);
        g.addColorStop(1, bright);
        ctx.fillStyle = g;
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,' + Math.max(0, -nx * 0.26 - ny * 0.36 + nz * 0.04) + ')';
        ctx.fill();
        ctx.strokeStyle = bright;
        ctx.lineWidth = Math.max(0.6, r * 0.021);
        ctx.stroke();
        ctx.clip();
        if (pattern === 'stars')
            for (let k = 1; k <= 36; k++) {
                ctx.fillStyle = '#efdcffb0';
                ctx.fillRect(Math.sin(k * 8) * r, Math.cos(k * 3.8) * r, r * 0.033, r * 0.033);
            }
        if (pattern === 'vein')
            for (let k = -1; k < 2; k++) {
                ctx.strokeStyle = bright + '66';
                ctx.beginPath();
                ctx.moveTo(-r, k * r * 0.65);
                ctx.lineTo(-0.2 * r, k * r * 0.65 + 0.3 * r);
                ctx.lineTo(0.14 * r, k * r * 0.65 + 0.22 * r);
                ctx.lineTo(r, k * r * 0.65 + 0.52 * r);
                ctx.stroke();
            }
        if (face.value === value) front = [cx, cy];
        else if (face.value && nz > 0.25 && sides <= 30) {
            ctx.fillStyle = ink;
            ctx.globalAlpha = 0.52;
            ctx.font = 'bold ' + r * 0.24 + 'px Georgia';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(face.value, cx, cy);
        }
        ctx.restore();
    }
    if (front) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = 'bold ' + r * (value === 100 ? 0.55 : 0.7) + 'px Georgia';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = dark;
        ctx.lineWidth = r * 0.07;
        ctx.strokeText(String(value), ...front);
        ctx.fillStyle = ink;
        ctx.fillText(String(value), ...front);
    }
    ctx.restore();
}
