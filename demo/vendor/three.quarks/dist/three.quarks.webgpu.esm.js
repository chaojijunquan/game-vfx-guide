/**
 * three.quarks v0.18.0 build Mon Nov 16 2026
 * https://quarks.art
 * Copyright 2026 Alchemist0823 <the.forrest.sun@gmail.com>, MIT
 */
import { RenderMode, BaseSpriteBatch, getSpriteInstanceLayout, VFXBatch, TRAIL_POINT_LAYOUT, BaseBatchedRenderer } from 'three.quarks';
export * from 'three.quarks';
import { LinearSRGBColorSpace, Sphere, BufferGeometry, DynamicDrawUsage, AdditiveBlending, Vector2, HalfFloatType, DepthTexture, UnsignedByteType, SRGBColorSpace, NoToneMapping } from 'three';
import { MaterialReferenceNode, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, NodeMaterial, StorageBufferAttribute, RenderTarget, QuadMesh } from 'three/webgpu';
import { vec2, attribute, context, floor, uv, materialReference, vertexStage, cross, positionGeometry, modelWorldMatrix, vec4, cameraViewMatrix, vec3, modelViewMatrix, modelNormalMatrix, Fn, sRGBTransferEOTF, positionView, mix, ceil, fract, vertexIndex, uint, select, float, screenUV, viewportDepthTexture, logarithmicDepthToViewZ, cameraNear, cameraFar, orthographicDepthToViewZ, perspectiveDepthToViewZ, normalLocal, positionLocal, cameraProjectionMatrix, If, normalize, transpose, sRGBTransferOETF, all, equal, storage, texture, renderOutput } from 'three/tsl';

function materialProperty(name, type) {
    return materialReference(name, type);
}
class UntransformedTextureReferenceNode extends MaterialReferenceNode {
    setNodeType(uniformType) {
        super.setNodeType(uniformType);
        this.node.updateMatrix = false;
    }
}
function materialTextureAt(name, uvNode) {
    const reference = new UntransformedTextureReferenceNode(name, 'texture');
    return context(reference, { getUV: () => uvNode });
}
function rotateByQuaternion(q, v) {
    const qv = q.xyz;
    return v.add(cross(qv, cross(qv, v).add(v.mul(q.w))).mul(2.0));
}
const tileCount = vec2(materialProperty('uTileCount', 'float'), materialProperty('vTileCount', 'float'));
const uvTile = attribute('uvTile', 'float');
function tileUV(uvNode, tileIndex) {
    const col = tileIndex.mod(tileCount.x);
    const row = tileCount.y.sub(floor(tileIndex.div(tileCount.x))).sub(1.0);
    return vertexStage(uvNode.add(vec2(col, row)).div(tileCount));
}
function billboardPositionView(mode) {
    const offset = attribute('offset', 'vec3');
    const rotation = attribute('rotation', 'float');
    const size = attribute('size', 'vec3');
    const aligned = positionGeometry.xy.mul(size.xy);
    const c = rotation.cos();
    const s = rotation.sin();
    const rotated = vec2(c.mul(aligned.x).sub(s.mul(aligned.y)), s.mul(aligned.x).add(c.mul(aligned.y)));
    if (mode === 'horizontal') {
        const world = modelWorldMatrix.mul(vec4(offset, 1.0)).add(vec4(rotated.x, 0.0, rotated.y.negate(), 0.0));
        return cameraViewMatrix.mul(world).xyz;
    }
    if (mode === 'vertical') {
        const world = modelWorldMatrix.mul(vec4(offset, 1.0)).add(vec4(0.0, rotated.y, 0.0, 0.0));
        return cameraViewMatrix.mul(world).xyz.add(vec3(rotated.x, 0.0, 0.0));
    }
    return modelViewMatrix.mul(vec4(offset, 1.0)).xyz.add(vec3(rotated, 0.0));
}
function stretchedBillboardPositionView() {
    const offset = attribute('offset', 'vec3');
    const size = attribute('size', 'vec3');
    const velocity = attribute('velocity', 'vec4');
    const lengthFactor = velocity.w;
    const avgSize = size.x.add(size.y).mul(0.5);
    const mvPosition = modelViewMatrix.mul(vec4(offset, 1.0)).xyz;
    const viewVelocity = cameraViewMatrix.mul(vec4(modelNormalMatrix.mul(velocity.xyz), 0.0)).xyz;
    const vlength = viewVelocity.length();
    const side = cross(mvPosition, viewVelocity).normalize().mul(positionGeometry.y).mul(avgSize);
    const along = viewVelocity
        .mul(positionGeometry.x.add(0.5))
        .mul(lengthFactor.div(vlength).add(1.0))
        .mul(avgSize);
    return mvPosition.add(side).sub(along);
}
function applyParticleMeshTransform(builder, positionLocal, normalLocal) {
    const offset = attribute('offset', 'vec3');
    const rotation = attribute('rotation', 'vec4');
    const size = attribute('size', 'vec3');
    positionLocal.assign(rotateByQuaternion(rotation, positionLocal.mul(size)).add(offset));
    if (builder.hasGeometryAttribute('normal')) {
        normalLocal.assign(rotateByQuaternion(rotation, normalLocal.div(size)));
    }
}
function decodeDisplayColor(rgb, fast) {
    return Fn((builder) => {
        if (builder.renderer.outputColorSpace === LinearSRGBColorSpace)
            return rgb;
        if (fast) {
            return rgb.mul(rgb.mul(rgb.mul(0.305306011).add(0.682171111)).add(0.012522878));
        }
        return sRGBTransferEOTF(rgb);
    })();
}
function sceneDepth(hasDepthTexture) {
    return Fn((builder) => {
        const depthSample = hasDepthTexture
            ? materialTextureAt('depthTexture', screenUV).x
            : viewportDepthTexture(screenUV).x;
        let viewZ;
        if (builder.renderer.logarithmicDepthBuffer) {
            viewZ = logarithmicDepthToViewZ(depthSample, cameraNear, cameraFar);
        }
        else if (builder.camera && builder.camera.isOrthographicCamera) {
            viewZ = orthographicDepthToViewZ(depthSample, cameraNear, cameraFar);
        }
        else {
            viewZ = perspectiveDepthToViewZ(depthSample, cameraNear, cameraFar);
        }
        return viewZ.negate();
    })();
}
function softParticleFade(hasDepthTexture) {
    const nearFade = materialProperty('softNearFade', 'float');
    const invFadeDistance = materialProperty('softInvFadeDistance', 'float');
    return invFadeDistance.mul(sceneDepth(hasDepthTexture).sub(nearFade).sub(positionView.z.negate())).saturate();
}
function inFrontOfScene() {
    return positionView.z.negate().lessThanEqual(sceneDepth(true).mul(1.0001).add(1e-4));
}
function sampleMap(tiled, blendTiles) {
    if (!tiled)
        return materialTextureAt('map', uv());
    const texel = materialTextureAt('map', tileUV(uv(), floor(uvTile)));
    if (!blendTiles)
        return texel;
    return mix(texel, materialTextureAt('map', tileUV(uv(), ceil(uvTile))), vertexStage(fract(uvTile)));
}
const tiledUVs = new Map();
const tileUVContext = context({
    getUV: (textureNode) => {
        const map = textureNode.value;
        if (map.isCubeTexture)
            return null;
        let tiled = tiledUVs.get(map.channel);
        if (tiled === undefined) {
            tiled = tileUV(uv(map.channel), floor(uvTile));
            tiledUVs.set(map.channel, tiled);
        }
        return tiled;
    },
});
const trailVertices = new WeakMap();
function trailVertex(points) {
    let vertex = trailVertices.get(points);
    if (vertex === undefined) {
        const segment = vertexIndex.div(6);
        const corner = vertexIndex.mod(6);
        const point = segment.add(uint(0b101100).shiftRight(corner).bitAnd(1));
        const record = (index, offset) => points.element(index.mul(3).add(offset));
        const flags = record(point, 2).w;
        const first = flags.mod(2).greaterThan(0.5);
        const last = flags.greaterThan(1.5);
        const side = select(uint(0b110010).shiftRight(corner).bitAnd(1).equal(1), float(-1), float(1));
        const head = record(point, 0);
        const uvRecord = record(point, 2);
        vertex = {
            position: head.xyz,
            previous: record(select(first, point, point.sub(1)), 0).xyz,
            next: record(select(last, point, point.add(1)), 0).xyz,
            width: head.w,
            side,
            color: vertexStage(record(point, 1)),
            uv: vertexStage(vec2(uvRecord.x, select(side.greaterThan(0), uvRecord.y, uvRecord.z))),
            skipped: record(segment, 2).w.greaterThan(1.5),
        };
        trailVertices.set(points, vertex);
    }
    return vertex;
}

const ONE = float(1.0);
function encodeColor(rgba, options) {
    if (options.colorSpaceMode === 'webgl-compatible') {
        return vec4(decodeDisplayColor(rgba.rgb, options.fastColorDecode), rgba.a);
    }
    return rgba;
}
const spriteGraphs = new Map();
function spriteGraph(options) {
    const tiled = options.uTileCount > 1 || options.vTileCount > 1;
    const hasMap = options.map !== null;
    const blend = hasMap && tiled && options.blendTiles;
    const key = [
        hasMap,
        tiled,
        blend,
        options.colorAsAlpha,
        options.alphaTest > 0,
        options.softParticles,
        options.depthTexture !== null,
        options.colorSpaceMode,
        options.fastColorDecode,
        !!options.manualDepthTest,
    ].join('|');
    let graph = spriteGraphs.get(key);
    if (graph === undefined) {
        let color = attribute('color', 'vec4');
        if (hasMap)
            color = color.mul(sampleMap(tiled, blend));
        const diffuse = color.toVar('quarksDiffuse');
        let mask = null;
        if (options.alphaTest > 0) {
            mask = diffuse.a.greaterThanEqual(materialProperty('quarksAlphaTest', 'float'));
        }
        if (options.manualDepthTest) {
            const visible = inFrontOfScene();
            mask = mask ? mask.and(visible) : visible;
        }
        let rgba = vec4(diffuse.rgb, options.colorAsAlpha ? diffuse.r : diffuse.a);
        if (options.softParticles) {
            rgba = rgba.mul(softParticleFade(options.depthTexture !== null));
        }
        graph = { color: encodeColor(rgba, options), mask };
        spriteGraphs.set(key, graph);
    }
    return graph;
}
class ParticleSpriteNodeMaterial extends NodeMaterial {
    static get type() {
        return 'ParticleSpriteNodeMaterial';
    }
    constructor(options) {
        super();
        this.isParticleSpriteNodeMaterial = true;
        this.renderMode = options.renderMode;
        this.softParticles = options.softParticles;
        this.map = options.map;
        this.uTileCount = options.uTileCount;
        this.vTileCount = options.vTileCount;
        this.quarksAlphaTest = options.alphaTest;
        this.softNearFade = options.softNearFade;
        this.softInvFadeDistance = 1.0 / (options.softFarFade - options.softNearFade);
        this.depthTexture = options.depthTexture;
        this.lights = false;
        this.fog = false;
        const graph = spriteGraph(options);
        this.colorNode = graph.color;
        this.maskNode = graph.mask;
        this.opacityNode = ONE;
    }
    customProgramCacheKey() {
        return `${super.customProgramCacheKey()}:${this.renderMode}:${this.blending}`;
    }
    setupPositionView(builder) {
        switch (this.renderMode) {
            case RenderMode.BillBoard:
                return billboardPositionView('billboard');
            case RenderMode.HorizontalBillBoard:
                return billboardPositionView('horizontal');
            case RenderMode.VerticalBillBoard:
                return billboardPositionView('vertical');
            case RenderMode.StretchedBillBoard:
                return stretchedBillboardPositionView();
            default:
                return super.setupPositionView(builder);
        }
    }
    setupPosition(builder) {
        const result = super.setupPosition(builder);
        if (this.renderMode === RenderMode.Mesh) {
            applyParticleMeshTransform(builder, positionLocal, normalLocal);
        }
        return result;
    }
    setupPremultipliedAlpha(_builder, outputNode) {
        return outputNode;
    }
}
function copyMaterialProperties(target, source) {
    const skip = new Set(['uuid', 'id', 'type', 'name', 'version', 'userData', 'defines', 'onBeforeCompile']);
    for (const key in source) {
        let property = key;
        if (key.startsWith('_')) {
            property = key.slice(1);
            if (!(property in target))
                continue;
        }
        if (skip.has(property) || property.startsWith('is'))
            continue;
        const value = source[property];
        if (typeof value === 'function')
            continue;
        target[property] = value;
    }
    target.name = source.name;
}
function setupLitParticle(material, source, options) {
    copyMaterialProperties(material, source);
    material.vertexColors = true;
    material.uTileCount = options.uTileCount;
    material.vTileCount = options.vTileCount;
    material.depthTexture = options.depthTexture;
    material.displaySpace = options.displaySpace;
    if (options.uTileCount > 1 || options.vTileCount > 1) {
        material.contextNode = tileUVContext;
    }
    if (options.manualDepthTest) {
        material.maskNode = inFrontOfScene();
    }
}
function litSetupOutput(material, superSetupOutput, builder, output) {
    const result = superSetupOutput(builder, output);
    return material.displaySpace ? vec4(sRGBTransferOETF(result.rgb), result.a) : result;
}
class ParticleMeshStandardNodeMaterial extends MeshStandardNodeMaterial {
    static get type() {
        return 'ParticleMeshStandardNodeMaterial';
    }
    constructor(source, options) {
        super();
        this.isParticleMeshNodeMaterial = true;
        this.uTileCount = 1;
        this.vTileCount = 1;
        this.depthTexture = null;
        this.displaySpace = false;
        setupLitParticle(this, source, options);
    }
    customProgramCacheKey() {
        return `${super.customProgramCacheKey()}:${this.blending}:${this.displaySpace}`;
    }
    setupPosition(builder) {
        const result = super.setupPosition(builder);
        applyParticleMeshTransform(builder, positionLocal, normalLocal);
        return result;
    }
    setupNormal() {
        const normal = super.setupNormal();
        return this.contextNode ? normal.context(this.contextNode.value) : normal;
    }
    setupOutput(builder, output) {
        return litSetupOutput(this, (b, o) => super.setupOutput(b, o), builder, output);
    }
}
class ParticleMeshPhysicalNodeMaterial extends MeshPhysicalNodeMaterial {
    static get type() {
        return 'ParticleMeshPhysicalNodeMaterial';
    }
    constructor(source, options) {
        super();
        this.isParticleMeshNodeMaterial = true;
        this.uTileCount = 1;
        this.vTileCount = 1;
        this.depthTexture = null;
        this.displaySpace = false;
        setupLitParticle(this, source, options);
    }
    customProgramCacheKey() {
        return `${super.customProgramCacheKey()}:${this.blending}:${this.displaySpace}`;
    }
    setupPosition(builder) {
        const result = super.setupPosition(builder);
        applyParticleMeshTransform(builder, positionLocal, normalLocal);
        return result;
    }
    setupNormal() {
        const normal = super.setupNormal();
        return this.contextNode ? normal.context(this.contextNode.value) : normal;
    }
    setupOutput(builder, output) {
        return litSetupOutput(this, (b, o) => super.setupOutput(b, o), builder, output);
    }
}
function allEqual(a, b) {
    return all(equal(a, b));
}
class ParticleTrailNodeMaterial extends NodeMaterial {
    static get type() {
        return 'ParticleTrailNodeMaterial';
    }
    constructor(options, pointsNode) {
        super();
        this.isParticleTrailNodeMaterial = true;
        this.lights = false;
        this.fog = false;
        this.map = options.map;
        this.depthTexture = options.depthTexture;
        this.pointsNode = pointsNode;
        const vertex = trailVertex(pointsNode);
        let color = vertex.color;
        if (options.map)
            color = color.mul(materialTextureAt('map', vertex.uv));
        this.colorNode = encodeColor(color, options);
        this.opacityNode = ONE;
        if (options.manualDepthTest)
            this.maskNode = inFrontOfScene();
    }
    customProgramCacheKey() {
        return `${super.customProgramCacheKey()}:${this.blending}`;
    }
    setupPosition() {
        return trailVertex(this.pointsNode).position;
    }
    setupPositionView() {
        return modelViewMatrix.mul(vec4(trailVertex(this.pointsNode).position, 1.0)).xyz;
    }
    setupModelViewProjection() {
        const vertex = trailVertex(this.pointsNode);
        return Fn(() => {
            const position = vertex.position.toVar();
            const previousPosition = vertex.previous.toVar();
            const nextPosition = vertex.next.toVar();
            const mvp = cameraProjectionMatrix.mul(modelViewMatrix);
            const clip = mvp.mul(vec4(position, 1.0)).toVar();
            const previousClip = mvp.mul(vec4(previousPosition, 1.0));
            const nextClip = mvp.mul(vec4(nextPosition, 1.0));
            const current = clip.xy.div(clip.w).toVar();
            const previous = select(allEqual(previousPosition, position), current, previousClip.xy.div(previousClip.w)).toVar();
            const next = select(allEqual(nextPosition, position), current, nextClip.xy.div(nextClip.w)).toVar();
            const dir = vec2().toVar();
            If(allEqual(next, current), () => {
                dir.assign(normalize(current.sub(previous)));
            })
                .ElseIf(allEqual(previous, current), () => {
                dir.assign(normalize(next.sub(current)));
            })
                .Else(() => {
                dir.assign(normalize(normalize(current.sub(previous)).add(normalize(next.sub(current)))));
            });
            const normal = transpose(cameraProjectionMatrix).mul(vec4(dir.y.negate().mul(vertex.width).mul(0.5), dir.x.mul(vertex.width).mul(0.5), 0.0, 1.0));
            const widened = vec4(clip.xy.add(normal.xy.mul(vertex.side)), clip.zw);
            return select(vertex.skipped, vec4(0.0), widened);
        })();
    }
    setupPremultipliedAlpha(_builder, outputNode) {
        return outputNode;
    }
}

function isLikelyMobileDevice() {
    if (typeof navigator === 'undefined')
        return false;
    const nav = navigator;
    if (nav.userAgentData && typeof nav.userAgentData.mobile === 'boolean') {
        return nav.userAgentData.mobile;
    }
    const ua = nav.userAgent || '';
    if (/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle|Opera Mini/i.test(ua))
        return true;
    return /Macintosh/.test(ua) && typeof nav.maxTouchPoints === 'number' && nav.maxTouchPoints > 1;
}
function createPerformanceProfile(options = {}) {
    const requested = options.target ?? 'desktop';
    const target = requested === 'auto' ? (isLikelyMobileDevice() ? 'mobile' : 'desktop') : requested;
    const defaults = target === 'mobile'
        ? {
            target,
            softParticles: false,
            frameBlending: true,
            fastColorDecode: true,
            halfFloat: false,
            colorSpaceMode: 'webgl-compatible',
            initialSpriteCapacity: 256,
            initialTrailCapacity: 4096,
        }
        : {
            target,
            softParticles: true,
            frameBlending: true,
            fastColorDecode: false,
            halfFloat: false,
            colorSpaceMode: 'webgl-compatible',
            initialSpriteCapacity: 1000,
            initialTrailCapacity: 10000,
        };
    const { target: _ignored, ...overrides } = options;
    const profile = { ...defaults };
    for (const key of Object.keys(overrides)) {
        if (overrides[key] !== undefined)
            profile[key] = overrides[key];
    }
    return profile;
}
function getRecommendedRendererSettings(profile, devicePixelRatio = typeof window !== 'undefined' ? window.devicePixelRatio : 1) {
    if (profile.target === 'mobile') {
        return {
            pixelRatio: Math.min(devicePixelRatio, 1.5),
            parameters: { antialias: false, powerPreference: 'low-power' },
        };
    }
    return {
        pixelRatio: Math.min(devicePixelRatio, 2),
        parameters: { antialias: true, powerPreference: 'high-performance' },
    };
}

function buildMaterialOptions(settings, profile, depthTexture, compositing) {
    const material = settings.material;
    const composited = compositing !== null && material.transparent;
    const depth = composited ? compositing.depthTexture : depthTexture;
    return {
        renderMode: settings.renderMode,
        map: material.map ?? null,
        uTileCount: settings.uTileCount,
        vTileCount: settings.vTileCount,
        blendTiles: settings.blendTiles && profile.frameBlending,
        colorAsAlpha: !!material.defines && material.defines['USE_COLOR_AS_ALPHA'] !== undefined,
        alphaTest: material.alphaTest || 0,
        softParticles: settings.softParticles &&
            (composited || profile.softParticles) &&
            (depth !== null || material.transparent),
        softNearFade: settings.softNearFade,
        softFarFade: settings.softFarFade,
        depthTexture: settings.softParticles || composited ? depth : null,
        colorSpaceMode: composited ? 'display' : profile.colorSpaceMode,
        fastColorDecode: profile.fastColorDecode,
        manualDepthTest: composited,
    };
}
function applyBlendState(target, source, composited) {
    target.transparent = source.transparent;
    target.depthWrite = !source.transparent;
    target.blending = source.blending;
    target.blendDst = source.blendDst;
    target.blendSrc = source.blendSrc;
    target.blendEquation = source.blendEquation;
    target.premultipliedAlpha = source.premultipliedAlpha;
    target.side = source.side;
    if (composited)
        target.depthTest = false;
}
function isPendingCubeTexture(texture) {
    return !!texture && texture.isCubeTexture === true && texture.isRenderTargetTexture !== true && texture.version === 0;
}
class WebGPUSpriteBatch extends BaseSpriteBatch {
    constructor(settings, profile = createPerformanceProfile(), compositingSource = null) {
        super(settings);
        this.isWebGPUBatch = true;
        this.depthTexture_ = null;
        this.compositingSource_ = null;
        this.pendingEnvMap_ = null;
        this.profile = profile;
        this.compositingSource_ = compositingSource;
        this.maxParticles = profile.initialSpriteCapacity;
        this.layout = getSpriteInstanceLayout(settings.renderMode, { halfFloat: profile.halfFloat });
        this.setupBuffers();
        this.rebuildMaterial();
    }
    rebuildMaterial() {
        this.layers.mask = this.settings.layers.mask;
        const source = this.settings.material;
        const compositing = this.compositingSource_ ? this.compositingSource_.compositing : null;
        const options = buildMaterialOptions(this.settings, this.profile, this.depthTexture_, compositing);
        const composited = options.manualDepthTest === true;
        let material;
        if (this.settings.renderMode === RenderMode.Mesh &&
            (source.type === 'MeshStandardMaterial' || source.type === 'MeshPhysicalMaterial')) {
            const litOptions = {
                uTileCount: this.settings.uTileCount,
                vTileCount: this.settings.vTileCount,
                displaySpace: composited,
                manualDepthTest: composited,
                depthTexture: composited ? options.depthTexture : null,
            };
            material =
                source.type === 'MeshStandardMaterial'
                    ? new ParticleMeshStandardNodeMaterial(source, litOptions)
                    : new ParticleMeshPhysicalNodeMaterial(source, litOptions);
            if (composited)
                material.depthTest = false;
            const envMap = material.envMap;
            this.pendingEnvMap_ = isPendingCubeTexture(envMap) ? envMap : null;
            if (this.pendingEnvMap_)
                material.envMap = null;
        }
        else {
            material = new ParticleSpriteNodeMaterial(options);
            applyBlendState(material, source, composited);
            if (!composited)
                material.depthTest = source.depthTest;
        }
        const previous = this.material;
        this.material = material;
        if (previous && previous !== material && previous.isNodeMaterial)
            previous.dispose();
    }
    update() {
        super.update();
        if (this.pendingEnvMap_ && !isPendingCubeTexture(this.pendingEnvMap_)) {
            this.pendingEnvMap_ = null;
            this.rebuildMaterial();
        }
    }
    applyDepthTexture(depthTexture) {
        if (this.depthTexture_ === depthTexture)
            return;
        this.depthTexture_ = depthTexture;
        if (this.settings.softParticles && this.profile.softParticles)
            this.rebuildMaterial();
    }
    dispose() {
        super.dispose();
        this.material.dispose();
    }
}
class WebGPUTrailBatch extends VFXBatch {
    constructor(settings, profile = createPerformanceProfile(), compositingSource = null) {
        super(settings);
        this.isWebGPUBatch = true;
        this.compositingSource_ = null;
        this.bounds_ = new Sphere();
        this.profile = profile;
        this.compositingSource_ = compositingSource;
        this.maxParticles = profile.initialTrailCapacity;
        this.setupBuffers();
        this.rebuildMaterial();
    }
    setupBuffers() {
        if (this.geometry)
            this.geometry.dispose();
        this.geometry = new BufferGeometry();
        this.geometry.setDrawRange(0, 0);
        this.geometry.boundingSphere = this.bounds_;
        this.points = new StorageBufferAttribute(new Float32Array(this.maxParticles * TRAIL_POINT_LAYOUT.stride), 4);
        this.points.setUsage(DynamicDrawUsage);
    }
    expandBuffers(target) {
        while (target >= this.maxParticles) {
            this.maxParticles *= 2;
        }
        this.setupBuffers();
    }
    rebuildMaterial() {
        this.layers.mask = this.settings.layers.mask;
        if (this.settings.renderMode !== RenderMode.Trail) {
            throw new Error('render mode unavailable');
        }
        const source = this.settings.material;
        const compositing = this.compositingSource_ ? this.compositingSource_.compositing : null;
        const options = buildMaterialOptions(this.settings, this.profile, null, compositing);
        options.softParticles = false;
        const pointsNode = storage(this.points, 'vec4', this.points.count)
            .toReadOnly()
            .setPBO(true)
            .setName('quarksTrailPoints');
        const material = new ParticleTrailNodeMaterial(options, pointsNode);
        applyBlendState(material, source, options.manualDepthTest === true);
        material.blending = source.blending || AdditiveBlending;
        const previous = this.material;
        this.material = material;
        if (previous && previous !== material && previous.isNodeMaterial)
            previous.dispose();
    }
    update() {
        const systems = this.collectVisibleSystems();
        let pointCount = 0;
        for (let s = 0; s < systems.length; s++) {
            const system = systems[s];
            for (let j = 0; j < system.particleNum; j++) {
                pointCount += system.particles[j].previous.length;
            }
        }
        if (pointCount > this.maxParticles) {
            this.expandBuffers(pointCount);
            this.rebuildMaterial();
        }
        const L = TRAIL_POINT_LAYOUT;
        const data = this.points.array;
        const uTileCount = this.settings.uTileCount;
        const vTileCount = this.settings.vTileCount;
        const tileWidth = 1 / uTileCount;
        const tileHeight = 1 / vTileCount;
        let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        let offset = 0;
        for (let s = 0; s < systems.length; s++) {
            const system = systems[s];
            const emitter = system.emitter;
            if (emitter.updateMatrixWorld) {
                emitter.updateWorldMatrix(true, false);
                emitter.updateMatrixWorld(true);
            }
            const m = system.emitter.matrixWorld.elements;
            const objectScale = (Math.hypot(m[0], m[1], m[2]) + Math.hypot(m[4], m[5], m[6]) + Math.hypot(m[8], m[9], m[10])) / 3;
            const worldSpace = system.worldSpace;
            for (let j = 0; j < system.particleNum; j++) {
                const particle = system.particles[j];
                const col = particle.uvTile % vTileCount;
                const row = Math.floor(particle.uvTile / vTileCount + 0.001);
                const v0 = (vTileCount - row - 1) * tileHeight;
                const v1 = (vTileCount - row) * tileHeight;
                const length = particle.previous.length;
                const e = worldSpace ? null : particle.parentMatrix ? particle.parentMatrix.elements : m;
                const widthScale = worldSpace || particle.parentMatrix ? 1 : objectScale;
                let i = 0;
                for (const record of particle.previous.values()) {
                    let x = record.position.x, y = record.position.y, z = record.position.z;
                    if (e !== null) {
                        const w = 1 / (e[3] * x + e[7] * y + e[11] * z + e[15]);
                        const tx = (e[0] * x + e[4] * y + e[8] * z + e[12]) * w;
                        const ty = (e[1] * x + e[5] * y + e[9] * z + e[13]) * w;
                        z = (e[2] * x + e[6] * y + e[10] * z + e[14]) * w;
                        x = tx;
                        y = ty;
                    }
                    if (x < minX)
                        minX = x;
                    if (y < minY)
                        minY = y;
                    if (z < minZ)
                        minZ = z;
                    if (x > maxX)
                        maxX = x;
                    if (y > maxY)
                        maxY = y;
                    if (z > maxZ)
                        maxZ = z;
                    data[offset + L.position] = x;
                    data[offset + L.position + 1] = y;
                    data[offset + L.position + 2] = z;
                    data[offset + L.width] = record.size * widthScale;
                    const color = record.color;
                    data[offset + L.color] = color.x;
                    data[offset + L.color + 1] = color.y;
                    data[offset + L.color + 2] = color.z;
                    data[offset + L.color + 3] = color.w;
                    data[offset + L.u] = (i / length + col) * tileWidth;
                    data[offset + L.v0] = v0;
                    data[offset + L.v1] = v1;
                    data[offset + L.flags] = (i === 0 ? 1 : 0) + (i === length - 1 ? 2 : 0);
                    offset += L.stride;
                    i++;
                }
            }
        }
        this.points.clearUpdateRanges();
        if (offset > 0)
            this.points.addUpdateRange(0, offset);
        this.points.needsUpdate = true;
        const pbo = this.points.pbo;
        if (pbo)
            pbo.needsUpdate = true;
        this.geometry.setDrawRange(0, (offset / L.stride) * 6);
        if (offset > 0) {
            this.bounds_.center.set((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
            this.bounds_.radius = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2;
        }
    }
    applyDepthTexture() {
    }
    dispose() {
        this.geometry.dispose();
        this.material.dispose();
    }
}

class WebGPUBatchedRenderer extends BaseBatchedRenderer {
    constructor(options = {}) {
        super();
        this.isWebGPUBatchedRenderer = true;
        this.compositing = null;
        this.profile = createPerformanceProfile(options);
    }
    createBatch(settings) {
        switch (settings.renderMode) {
            case RenderMode.Trail:
                return new WebGPUTrailBatch(settings, this.profile, this);
            case RenderMode.Mesh:
            case RenderMode.BillBoard:
            case RenderMode.VerticalBillBoard:
            case RenderMode.HorizontalBillBoard:
            case RenderMode.StretchedBillBoard:
                return new WebGPUSpriteBatch(settings, this.profile, this);
        }
        throw new Error('render mode unavailable');
    }
    setProfile(options) {
        this.profile = createPerformanceProfile(options);
        this.rebuildBatches();
    }
    setCompositing(depthTexture) {
        const current = this.compositing ? this.compositing.depthTexture : null;
        if (current === depthTexture)
            return;
        this.compositing = depthTexture ? { depthTexture } : null;
        this.rebuildBatches();
    }
    rebuildBatches() {
        const systems = Array.from(this.systemToBatchIndex.keys());
        for (const batch of this.batches) {
            this.remove(batch);
            batch.dispose();
        }
        this.batches = [];
        this.systemToBatchIndex.clear();
        for (const system of systems) {
            this.addSystem(system);
        }
        for (const batch of this.batches)
            batch.update();
    }
    dispose() {
        for (const batch of this.batches) {
            this.remove(batch);
            batch.dispose();
        }
        this.batches = [];
        this.systemToBatchIndex.clear();
    }
}

class QuarksCompositor {
    constructor(renderer, batchRenderer, options = {}) {
        this.size = new Vector2();
        this.visibility = [];
        this.renderer = renderer;
        this.batchRenderer = batchRenderer;
        this.sceneTarget = new RenderTarget(1, 1, { type: HalfFloatType, samples: options.samples ?? 0 });
        this.sceneTarget.depthTexture = new DepthTexture(1, 1);
        this.displayTarget = new RenderTarget(1, 1, { type: UnsignedByteType, depthBuffer: false });
        this.toneMapping = renderer.toneMapping;
        this.encodeQuad = new QuadMesh(this.createEncodeMaterial());
        const blit = new NodeMaterial();
        const texel = texture(this.displayTarget.texture, uv());
        blit.fragmentNode = vec4(sRGBTransferEOTF(texel.rgb), 1.0);
        this.blitQuad = new QuadMesh(blit);
        batchRenderer.setCompositing(this.sceneTarget.depthTexture);
    }
    createEncodeMaterial() {
        const encode = new NodeMaterial();
        encode.fragmentNode = renderOutput(texture(this.sceneTarget.texture, uv()), this.toneMapping, SRGBColorSpace);
        return encode;
    }
    resize() {
        this.renderer.getDrawingBufferSize(this.size);
        const { x, y } = this.size;
        if (this.sceneTarget.width !== x || this.sceneTarget.height !== y) {
            this.sceneTarget.setSize(x, y);
            this.displayTarget.setSize(x, y);
        }
    }
    render(scene, camera) {
        const renderer = this.renderer;
        this.resize();
        const previousTarget = renderer.getRenderTarget();
        const previousAutoClear = renderer.autoClear;
        const previousToneMapping = renderer.toneMapping;
        if (previousToneMapping !== this.toneMapping) {
            this.toneMapping = previousToneMapping;
            this.encodeQuad.material.dispose();
            this.encodeQuad.material = this.createEncodeMaterial();
        }
        const batches = this.batchRenderer.batches;
        this.visibility.length = batches.length;
        for (let i = 0; i < batches.length; i++) {
            this.visibility[i] = batches[i].visible;
            if (batches[i].material.transparent)
                batches[i].visible = false;
        }
        renderer.setRenderTarget(this.sceneTarget);
        renderer.render(scene, camera);
        renderer.setRenderTarget(this.displayTarget);
        this.encodeQuad.render(renderer);
        for (let i = 0; i < batches.length; i++) {
            batches[i].visible = this.visibility[i] && batches[i].material.transparent === true;
        }
        renderer.autoClear = false;
        renderer.render(this.batchRenderer, camera);
        renderer.autoClear = previousAutoClear;
        for (let i = 0; i < batches.length; i++)
            batches[i].visible = this.visibility[i];
        renderer.toneMapping = NoToneMapping;
        renderer.setRenderTarget(previousTarget);
        this.blitQuad.render(renderer);
        renderer.toneMapping = previousToneMapping;
    }
    dispose() {
        this.batchRenderer.setCompositing(null);
        this.sceneTarget.dispose();
        this.displayTarget.dispose();
        this.encodeQuad.material.dispose();
        this.blitQuad.material.dispose();
    }
}

const BatchedRenderer = WebGPUBatchedRenderer;
const BatchedParticleRenderer = WebGPUBatchedRenderer;

export { BatchedParticleRenderer, BatchedRenderer, ParticleMeshPhysicalNodeMaterial, ParticleMeshStandardNodeMaterial, ParticleSpriteNodeMaterial, ParticleTrailNodeMaterial, QuarksCompositor, WebGPUBatchedRenderer, WebGPUSpriteBatch, WebGPUTrailBatch, applyParticleMeshTransform, billboardPositionView, createPerformanceProfile, decodeDisplayColor, getRecommendedRendererSettings, inFrontOfScene, isLikelyMobileDevice, materialProperty, materialTextureAt, rotateByQuaternion, sampleMap, softParticleFade, stretchedBillboardPositionView, tileUV, tileUVContext, trailVertex };
