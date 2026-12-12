import {
    AnimationMixer,
    Box3,
    DirectionalLight,
    Group,
    HemisphereLight,
    LoadingManager,
    OrthographicCamera,
    Scene,
    Vector3,
    WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { labelText as t } from './locale.mjs';

const size = 640,
    maxVertices = 600_000;
let viewport;
function getViewport() {
    if (viewport) return viewport;
    let renderer;
    try {
        renderer = new WebGLRenderer({ alpha: true, antialias: true });
    } catch {
        throw new Error(t('這個瀏覽器無法啟動 WebGL 2。'));
    }
    renderer.setSize(size, size, false);
    renderer.setClearColor(0, 0);
    const scene = new Scene(),
        camera = new OrthographicCamera(-1.04, 1.04, 1.04, -1.04, 0.01, 10);
    camera.position.z = 4;
    const key = new DirectionalLight(0xFF_FF_FF, 2.4);
    key.position.set(3, 4, 5);
    const rim = new DirectionalLight(0xC9_CF_FF, 1.8);
    rim.position.set(-4, 2, -1);
    scene.add(new HemisphereLight(0xFF_FF_FF, 0xAF_A6_CB, 2), key, rim);
    viewport = { renderer, scene, camera };
    return viewport;
}
function disposeObject(root) {
    const geometry = new Set(),
        materials = new Set(),
        textures = new Set();
    root.traverse((obj) => {
        if (obj.geometry) geometry.add(obj.geometry);
        if (obj.material) for (const mat of [obj.material].flat()) materials.add(mat);
        obj.skeleton?.dispose();
    });
    for (const mat of materials) {
        for (const value of Object.values(mat)) if (value?.isTexture) textures.add(value);
        mat.dispose();
    }
    for (const tex of textures) {
        tex.dispose();
        tex.image?.close?.();
    }
    for (const item of geometry) item.dispose();
}
function documentOf(bytes, binary) {
    if (!binary) return JSON.parse(new TextDecoder().decode(bytes));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (
        view.byteLength < 20 ||
        view.getUint32(0, true) !== 0x46_54_6C_67 ||
        view.getUint32(4, true) !== 2 ||
        view.getUint32(8, true) !== view.byteLength ||
        view.getUint32(16, true) !== 0x4E_4F_53_4A ||
        view.getUint32(12, true) > view.byteLength - 20
    )
        throw new Error(t('無法讀取模型格式。'));
    return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + view.getUint32(12, true))));
}
function checkDocument(doc) {
    if (doc.asset?.version !== '2.0') throw new Error(t('只支援 glTF 2.0。'));
    for (const item of [...(doc.images ?? []), ...(doc.buffers ?? [])]) {
        if (
            item.uri &&
            !/^data:(?:image\/(?:png|jpeg|webp)|application\/(?:octet-stream|gltf-buffer));base64,/i.test(
                item.uri,
            )
        )
            throw new Error(t('請將外部貼圖及資料嵌入 GLB 或 glTF。'));
    }
    const unsupported = [
        'KHR_draco_mesh_compression',
        'EXT_meshopt_compression',
        'KHR_meshopt_compression',
        'KHR_texture_basisu',
    ];
    if (doc.extensionsRequired?.some((ext) => unsupported.includes(ext)))
        throw new Error(t('請匯出未經 Draco、Meshopt 或 KTX2 壓縮的模型。'));
    if (
        (doc.nodes?.length || 0) > 4096 ||
        doc.accessors?.some((a) => a.count > maxVertices * 3) ||
        doc.buffers?.some((b) => b.byteLength > 8 * 1024 ** 2)
    )
        throw new Error(t('模型超出幾何容量限制。'));
}
function decodeBase64(encoded) {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(encoded);
    const raw = atob(encoded);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.codePointAt(i);
    return bytes;
}
export async function loadModel(data) {
    getViewport();
    const comma = data.indexOf(','),
        mime = data.slice(5, comma).split(';')[0];
    const bytes = decodeBase64(data.slice(comma + 1));
    const manager = new LoadingManager();
    manager.setURLModifier((url) => {
        if (!url.startsWith('blob:') && !url.startsWith('data:'))
            throw new Error(t('請將外部貼圖及資料嵌入 GLB 或 glTF。'));
        return url;
    });
    let root, clip;
    try {
        if (mime === 'model/obj') {
            const source = new TextDecoder().decode(bytes);
            root = new OBJLoader(manager).parse(source);
        } else {
            const binary = mime === 'model/gltf-binary',
                doc = documentOf(bytes, binary);
            checkDocument(doc);
            const gltf = await new GLTFLoader(manager).parseAsync(
                binary ? bytes.buffer : JSON.stringify(doc),
                '',
            );
            root = gltf.scene;
            clip = gltf.animations[0];
        }
        let vertices = 0;
        root.traverse((o) => {
            vertices += (o.geometry?.attributes.position?.count ?? 0) * (o.isInstancedMesh ? o.count : 1);
        });
        if (!vertices) throw new Error(t('模型沒有可顯示的幾何內容。'));
        if (vertices > maxVertices) throw new Error(t('模型超出幾何容量限制。'));
        const box = new Box3().setFromObject(root),
            center = box.getCenter(new Vector3());
        const radius = box.getSize(new Vector3()).length() / 2;
        if (!Number.isFinite(radius) || radius <= 0) throw new Error(t('無法讀取模型格式。'));
        const anchor = new Group(),
            pose = new Group();
        anchor.add(root);
        anchor.position.copy(center).multiplyScalar(-1);
        pose.add(anchor);
        pose.scale.setScalar(1 / radius);
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        const mixer = clip ? new AnimationMixer(root) : null;
        if (mixer) mixer.clipAction(clip).play();
        const mouths = [];
        root.traverse((obj) => {
            for (const [name, index] of Object.entries(obj.morphTargetDictionary || {})) {
                if (/^(aa|a|jawopen|mouthopen|fcl_mth_a|vrc\.v_aa)$/i.test(name))
                    mouths.push({ obj, index, rest: obj.morphTargetInfluences[index] });
            }
        });
        let lastYaw, lastPitch, lastTime, lastVoice;
        return {
            animated: !!mixer,
            draw(yaw, pitch, time = 0, voice = 0) {
                if (
                    yaw !== lastYaw ||
                    pitch !== lastPitch ||
                    (mixer && lastTime !== time) ||
                    (mouths.length > 0 && lastVoice !== voice)
                ) {
                    for (const { obj, index, rest } of mouths) obj.morphTargetInfluences[index] = rest;
                    if (mixer) mixer.setTime(clip.duration ? time % clip.duration : 0);
                    if (voice) for (const { obj, index } of mouths) obj.morphTargetInfluences[index] = voice;
                    lastTime = time;
                    lastVoice = voice;
                    const { renderer, scene, camera } = getViewport();
                    pose.rotation.set((pitch * Math.PI) / 180, (yaw * Math.PI) / 180, 0, 'XYZ');
                    scene.add(pose);
                    try {
                        renderer.render(scene, camera);
                        ctx.clearRect(0, 0, size, size);
                        ctx.drawImage(renderer.domElement, 0, 0);
                    } finally {
                        scene.remove(pose);
                    }
                    lastYaw = yaw;
                    lastPitch = pitch;
                }
                return canvas;
            },
            dispose() {
                mixer?.stopAllAction();
                mixer?.uncacheRoot(root);
                disposeObject(root);
                canvas.width = 1;
                canvas.height = 1;
            },
        };
    } catch (error) {
        if (root) disposeObject(root);
        throw error;
    }
}
export function readModelFile(file) {
    const mime = {
        vrm: 'model/gltf-binary',
        glb: 'model/gltf-binary',
        gltf: 'model/gltf+json',
        obj: 'model/obj',
    }[file.name.split('.').pop()?.toLowerCase()];
    if (!mime || file.size > 8 * 1024 ** 2) throw new Error(t('請選 8 MiB 內的 GLB、內嵌 glTF 或 OBJ。'));
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener('load', () =>
            resolve('data:' + mime + reader.result.slice(reader.result.indexOf(';base64,'))),
        );
        reader.addEventListener('error', () => reject(reader.error));
        reader.readAsDataURL(file);
    });
}
