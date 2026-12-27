"""Builds the Over Omaha city model from public data. Runs on GitHub Actions.

Aerial photos: USDA NAIP (public domain). Terrain and heights: USGS 3DEP lidar (public domain).
Buildings, water and bridges: OpenStreetMap contributors (ODbL). No Google content is used.
Output coordinates match the simulator: x west, y up, z north, metres from HOME.
"""
import json, os, re, sys, math, gzip, subprocess, urllib.request, urllib.parse, time, collections
from concurrent.futures import ThreadPoolExecutor
import numpy as np, rasterio, mapbox_earcut as earcut
from rasterio.vrt import WarpedVRT
from rasterio.windows import Window
from rasterio.enums import Resampling
from rasterio.transform import from_origin
from rasterio.features import rasterize, shapes
from scipy import ndimage as ndi
from shapely.geometry import Polygon, MultiPolygon, LineString, Point, box, shape
from shapely.ops import polygonize, unary_union, linemerge, snap
from shapely.strtree import STRtree
from shapely import affinity
from PIL import Image
import pyproj

HOME = (41.2565, -95.9345, 285.0)
CH, NX, NY, TEX = 640, 8, 9, 2048               # chunk size in metres, grid, texture pixels
UTM = 'EPSG:26915'
OUT = sys.argv[1]; os.makedirs(OUT, exist_ok=True); REP = {}
# Plain UTM maths. NAD83 and WGS84 differ by about a metre here, which does not matter for flying.
class Utm:
    p = pyproj.Proj('+proj=utm +zone=15 +ellps=GRS80 +units=m')
    def __init__(s, inv): s.inv = inv
    def transform(s, x, y): return s.p(x, y, inverse=s.inv)
wgs, ll = Utm(True), Utm(False)
print('origin check', ll.transform(-95.935, 41.260), flush=True)
cx, cy = ll.transform(-95.935, 41.260)
X0, Y1 = round(cx - NX * CH / 2), round(cy + NY * CH / 2)   # north-west corner
X1, Y0 = X0 + NX * CH, Y1 - NY * CH
AREA = box(X0, Y0, X1, Y1)
with rasterio.open('/vsicurl/https://cdn.proj.org/us_noaa_g2018u0.tif') as g: GEOID = float(next(g.sample([(HOME[1] % 360 if g.bounds.left >= 0 else HOME[1], HOME[0])]))[0])
topo = pyproj.Transformer.from_pipeline(f'+proj=pipeline +step +proj=unitconvert +xy_in=deg +xy_out=rad +step +proj=cart +ellps=WGS84 +step +proj=topocentric +ellps=WGS84 +lat_0={HOME[0]} +lon_0={HOME[1]} +h_0={HOME[2]}')
def local(x, y, z):
    lo, la = wgs.transform(np.asarray(x, float), np.asarray(y, float)); h = np.asarray(z, float) + GEOID
    e, n, u = topo.transform(lo, la, h)
    return np.stack([-e, u, n], -1)
REP['geoid'] = GEOID; REP['origin'] = [cx, cy, X0, Y1]

UA = {'User-Agent': 'over-omaha city builder (github.com/joshbartlettband-web/over-omaha)'}
def get(u, d=None, h={}):
    for k in range(4):
        try: return urllib.request.urlopen(urllib.request.Request(u, data=d, headers={**UA, **h}), timeout=240).read()
        except Exception as e:
            print('retry', u[:80], e); time.sleep(15 * (k + 1))
    raise SystemExit('could not fetch ' + u)
PC = 'https://planetarycomputer.microsoft.com/api/'
def items(col, b, pick=lambda f: True):
    x = [wgs.transform(b[i], b[j]) for i in (0, 2) for j in (1, 3)]
    bb = [min(p[0] for p in x), min(p[1] for p in x), max(p[0] for p in x), max(p[1] for p in x)]
    r = json.loads(get(PC + 'stac/v1/search', json.dumps({'collections': [col], 'bbox': bb, 'limit': 400}).encode(), {'Content-Type': 'application/json'}))['features']
    tok = json.loads(get(PC + 'sas/v1/token/' + col))['token']
    return [(f, tok) for f in r if pick(f)]
os.environ.update(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR', GDAL_HTTP_MAX_RETRY='5', GDAL_HTTP_RETRY_DELAY='3', CPL_VSIL_CURL_ALLOWED_EXTENSIONS='.tif', GDAL_CACHEMAX='1500')
def mosaic(its, asset, b, res, bands, rs, nod=None, dt='float32', small=False):
    w, h = round((b[2] - b[0]) / res), round((b[3] - b[1]) / res)
    out = np.full((len(bands), h, w), np.nan if dt == 'float32' else 90, dt); done = np.zeros((h, w), bool); T = from_origin(b[0], b[3], res, res); STEP = 4096
    for f, tok in its:
        if done.all(): break
        with rasterio.open('/vsicurl/' + f['assets'][asset]['href'] + '?' + tok, **({'overview_level': 2 if f['properties'].get('gsd', 1) < .5 else 1} if small else {})) as s, WarpedVRT(s, crs=UTM, transform=T, width=w, height=h, resampling=rs, add_alpha=s.nodata is None, nodata=s.nodata) as v:
            for r in range(0, h, STEP):
                for c in range(0, w, STEP):
                    W = Window(c, r, min(STEP, w - c), min(STEP, h - r)); D = done[r:r + W.height, c:c + W.width]
                    if D.all(): continue
                    al = v.read(v.count, window=W) if s.nodata is None else None
                    if al is not None and not al.any(): continue
                    a = v.read(bands, window=W); ok = al > 0 if al is not None else (a[0] != s.nodata) & (a[0] > -1000)
                    if nod is not None: ok &= a[:3].astype('uint16').sum(0) > nod
                    m = ok & ~D; out[:, r:r + W.height, c:c + W.width][:, m] = a[:, m]; D |= m
        print(asset, f['id'], round(float(done.mean()), 3), flush=True)
    return out
newest = lambda p: sorted(p, key=lambda q: (q[0]['id'][:2] == 'ne', q[0]['properties'].get('datetime') or ''), reverse=True)

# ---------- terrain and heights ----------
PAD = 60; B = (X0 - PAD, Y0 - PAD, X1 + PAD, Y1 + PAD); HR = 2.0
dtm = mosaic(items('3dep-lidar-dtm', B), 'data', B, HR, [1], Resampling.bilinear)[0]
dsm = mosaic(items('3dep-lidar-dsm', B), 'data', B, HR, [1], Resampling.nearest)[0]
sea = mosaic(items('3dep-seamless', B, lambda f: f['properties'].get('gsd') == 10), 'data', B, HR, [1], Resampling.bilinear)[0]
REP['dtm'] = [float(np.nanmin(dtm)), float(np.nanmedian(dtm)), float(np.nanmax(dtm)), float(np.isnan(dtm).mean())]
REP['dtm_minus_seamless'] = float(np.nanmedian(dtm - sea))
HAVE = ~np.isnan(dsm) & ~np.isnan(dtm)
dtm = np.where(np.isnan(dtm), sea + np.nan_to_num(REP['dtm_minus_seamless']), dtm)
if np.isnan(dtm).any(): dtm = dtm[tuple(ndi.distance_transform_edt(np.isnan(dtm), return_distances=False, return_indices=True))]
hag = np.where(HAVE, dsm - dtm, 0)
smooth = ndi.gaussian_filter(dtm, 2)
def at(a, x, y):
    r = ndi.map_coordinates(a, [np.atleast_1d((B[3] - np.asarray(y, float)) / HR - .5), np.atleast_1d((np.asarray(x, float) - B[0]) / HR - .5)], order=1, mode='nearest')
    return r if np.ndim(x) else r[0]

# ---------- OpenStreetMap ----------
sw, ne = wgs.transform(X0, Y0), wgs.transform(X1, Y1); bb = f'{sw[1]-.002},{sw[0]-.004},{ne[1]+.002},{ne[0]+.004}'
q = f'''[out:json][timeout:220];(way["building"]({bb});relation["building"]({bb});way["building:part"]({bb});relation["building:part"]({bb});
way["natural"="water"]({bb});relation["natural"="water"]({bb});way["bridge"]["highway"]({bb});way["bridge"]["railway"]({bb});way["man_made"="bridge"]({bb});
nwr["bridge:support"]({bb});nwr["man_made"~"tower|chimney|mast"]({bb}););out geom;'''
osm = json.loads(get('https://overpass-api.de/api/interpreter', urllib.parse.urlencode({'data': q}).encode()))['elements']
def pts(g): x, y = ll.transform([p['lon'] for p in g if p], [p['lat'] for p in g if p]); return list(zip(x, y))
def polys(e):
    if e['type'] == 'way':
        p = pts(e.get('geometry', [])); return [Polygon(p).buffer(0)] if len(p) > 3 and p[0] == p[-1] else []
    o = [LineString(pts(m['geometry'])) for m in e.get('members', []) if m.get('role') != 'inner' and len(m.get('geometry') or []) > 1]
    i = [LineString(pts(m['geometry'])) for m in e.get('members', []) if m.get('role') == 'inner' and len(m.get('geometry') or []) > 1]
    if not o: return []
    A = unary_union(list(polygonize(unary_union(o)))); H = unary_union(list(polygonize(unary_union(i)))) if i else None
    return [A.difference(H) if H else A]
def flat(g): return [p for p in (g.geoms if hasattr(g, 'geoms') else [g]) if p.geom_type == 'Polygon' and p.area > 4]
num = lambda s: float(re.sub(r'[^0-9.]', '', s) or 0) * (.3048 if re.search(r"ft|'", s) else 1) if s else 0
B_, P_, water, bridges, misc = [], [], [], [], []
for e in osm:
    t = e.get('tags', {})
    if 'building:part' in t and t['building:part'] != 'no': P_ += [(p, t) for g in polys(e) for p in flat(g)]
    elif 'building' in t and t['building'] != 'no': B_ += [(p, t) for g in polys(e) for p in flat(g)]
    elif t.get('natural') == 'water': water += [p for g in polys(e) for p in flat(g)]
    elif 'bridge' in t and e['type'] == 'way' and ('highway' in t or 'railway' in t): bridges.append((LineString(pts(e['geometry'])), t))
    else: misc.append([e['type'], t, (pts([e])[0] if e['type'] == 'node' else None)])
REP['misc'] = misc[:40]; REP['kerrey'] = [[t, round(l.length), [round(v) for v in l.bounds]] for l, t in bridges if 'Kerrey' in json.dumps(t)]
tree = STRtree([p for p, _ in P_]) if P_ else None
solid = []
for p, t in B_:
    if tree is not None:
        inside = [P_[i][0] for i in tree.query(p) if P_[i][0].centroid.within(p.buffer(1))]
        if inside and unary_union(inside).area > .6 * p.area: continue
    solid.append((p, t))
solid += P_
REP['buildings'] = [len(B_), len(P_), len(solid), len(water), len(bridges)]

foot = rasterize([(p.buffer(5), 1) for p, _ in solid], dtm.shape, transform=from_origin(B[0], B[3], HR, HR)).astype(bool)
def fill(a, hole):                                    # interpolate across holes, coarse to fine
    if min(a.shape) < 8 or not hole.any(): return np.where(hole, np.nanmean(np.where(hole, np.nan, a)) if (~hole).any() else 300, a)
    h, w = a.shape; H, W = h // 2, w // 2; ok = ~hole[:H * 2, :W * 2]; v = np.where(ok, a[:H * 2, :W * 2], 0); n = ok.reshape(H, 2, W, 2).sum((1, 3)); m = v.reshape(H, 2, W, 2).sum((1, 3)) / np.maximum(n, 1)
    c = fill(m, n == 0); up = ndi.map_coordinates(c, np.mgrid[0:h, 0:w] / 2 - .25, order=1, mode='nearest'); return np.where(hole, up, a)
top = np.where(HAVE, dsm, np.nan); dtm = fill(dtm, foot); smooth = ndi.gaussian_filter(dtm, 2); hag = np.where(HAVE, top - dtm, 0)

# ---------- aerial photo ----------
RES = CH / TEX; PB = (X0, Y0, X1, Y1)
naip = newest(items('naip', PB)); REP['naip'] = [f['id'] for f, _ in naip[:6]]
photo = mosaic(naip, 'image', PB, RES, [1, 2, 3, 4], Resampling.cubic, nod=0, dt='uint8')
rgb = photo[:3]; NS = 4; n4, r4 = photo[3, ::NS, ::NS].astype('float32'), rgb[0, ::NS, ::NS].astype('float32'); ndvi = (n4 - r4) / (n4 + r4 + 1); del n4, r4
s = rgb[:, ::16, ::16].reshape(3, -1); lo, hi = np.percentile(s, 1, 1), np.percentile(s, 99.85, 1); REP['levels'] = [lo.tolist(), hi.tolist()]
def grade(a, lo=lo, hi=hi):
    a = np.clip((a - (lo * .85)[:, None, None]) / (hi - lo * .85)[:, None, None], 0, 1) ** 1.12
    g = a.mean(0, keepdims=True); return np.clip((g + (a - g) * 1.3) * 255, 0, 255).astype('uint8').transpose(1, 2, 0)
jobs = []; pool = ThreadPoolExecutor(4)
def ktx(img, name, q=170): jobs.append(pool.submit(ktx1, img.copy(), name, q))
def ktx1(img, name, q):
    Image.fromarray(img).save(f'/tmp/{name}.png', compress_level=1); subprocess.run(['toktx', '--t2', '--encode', 'etc1s', '--threads', '1', '--clevel', '1', '--qlevel', str(q), '--genmipmap', '--assign_oetf', 'srgb', '--assign_primaries', 'bt709', f'{OUT}/{name}.ktx2', f'/tmp/{name}.png'], check=True); os.remove(f'/tmp/{name}.png')
view = np.concatenate([grade(rgb[:, r:r + TEX].astype('float32')) for r in range(0, rgb.shape[1], TEX)]); del photo, rgb
print('photo ready', flush=True)
Image.fromarray(view[::8, ::8]).save('/tmp/preview.jpg', quality=85)

# ---------- meshes ----------
Q = .02
class Buf:
    def __init__(s): s.v, s.a, s.i, s.n = [], [], [], 0
    def add(s, v, a, i): s.v.append(v); s.a.append(a); s.i.append(np.asarray(i, 'uint32') + s.n); s.n += len(v)
def quads(n): k = np.arange(n) * 4; return np.stack([k, k + 1, k + 2, k + 2, k + 1, k + 3], -1).ravel()
def seedof(p): return int(abs(p.centroid.x * 13.7 + p.centroid.y * 7.3)) % 251
BRICK = [(142, 84, 66), (158, 98, 74), (124, 74, 60), (170, 118, 92), (112, 78, 66)]; STONE = [(196, 184, 164), (178, 170, 158), (206, 198, 184), (160, 150, 138), (188, 172, 146)]
SIDE = [(214, 208, 196), (190, 196, 196), (176, 164, 146), (222, 218, 210), (150, 160, 166), (198, 182, 150)]; GLASS = [(92, 116, 134), (104, 122, 130), (84, 104, 124)]
# Finishes for named places, approximate. Kinds: 0 house, 1 brick, 2 stone or concrete, 3 glass, 4 low box, 5 plain masonry, 6 parking deck, 7 metal panel
STYLE = [(re.compile(a, re.I), k, c) for a, k, c in [
    ('CHI Health Center Omaha', 7, (208, 212, 214)), ('Charles Schwab Field', 5, (158, 104, 82)), ('Kiewit Luminarium', 7, (226, 228, 226)), ('Joslyn Art', 5, (216, 184, 170)),
    ('Holland Performing', 5, (218, 210, 194)), ('Durham Museum', 5, (226, 214, 190)), ('Central High', 2, (206, 196, 174)), ('County Courthouse', 2, (208, 202, 188)), ('Civic Center', 2, (200, 192, 178)),
    ('Zorinsky', 2, (188, 172, 152)), ('Hruska', 2, (214, 204, 186)), ('State Office Building', 2, (196, 186, 170)), ('^Gallup', 1, (170, 114, 88)), ('Hilton Omaha', 2, (208, 190, 162)), ('Steelhouse', 7, (62, 64, 68)),
    ('KANEKO|Hot Shops|Bemis|Mastercraft|Brickline|Car Barn', 1, (152, 88, 66)), ('Orpheum', 1, (178, 130, 98)), ('Rose Blumkin', 5, (192, 142, 98)), ('The Brandeis', 2, (222, 212, 192)), ('Kiewit Plaza$', 2, (214, 210, 202)),
    ('Riverfront Place Tower', 2, (202, 180, 154)), ('BLUEBARN|Blue Barn', 7, (134, 80, 52)), ('Federal Reserve', 2, (206, 192, 170)), ('World.Herald', 2, (196, 184, 166)), ('Union Pacific Center', 3, (96, 122, 132)),
    ('First National Tech|First National Bank', 2, (190, 178, 162)), ('Woodmen', 2, (206, 202, 194)), ('Mutual of Omaha H', 3, (120, 146, 164)), ('United of Omaha|^Mutual of Omaha$', 2, (204, 198, 186)), ('Magnolia', 1, (182, 138, 108)),
    ('Conagra', 1, (166, 108, 84)), ('Marriott|Capitol District Ap|Hyatt Place', 2, (176, 160, 142)), ('Creighton|Harper Center|Criss|Hixson|Rigge|Reinert|Skutt|Graves|Opus|Brandeis Hall', 1, (160, 100, 78)),
    ('Garage|Parking|Ramp|Capitol$', 6, (188, 184, 176)), ('Casino', 2, (202, 184, 156)), ('Storage|Stripping|Pipe|Manufacturing|Distribution|Cintas|Car Lot|Midtown Doors', 7, (196, 194, 188))]]
def hexcol(s):
    m = re.fullmatch(r'#?([0-9a-fA-F]{6})', s or ''); return tuple(int(m[1][i:i + 2], 16) for i in (0, 2, 4)) if m else None
chunks = collections.defaultdict(lambda: dict(wall=Buf(), roof=Buf(), hwall=Buf(), hroof=Buf(), tree=[]))
def key(x, y): i, j = int((x - X0) // CH), int((Y1 - y) // CH); return (i, j) if 0 <= i < NX and 0 <= j < NY else None
def centre(k): return X0 + (k[0] + .5) * CH, Y1 - (k[1] + .5) * CH
def uv(k, x, y): return np.stack([(np.asarray(x) - X0 - k[0] * CH) / CH, (Y1 - k[1] * CH - np.asarray(y)) / CH], -1)
big = Image.fromarray(view[::4, ::4]); small = np.asarray(big).astype(int)
def colour(p): r, c = int((Y1 - p.y) / (RES * 4)), int((p.x - X0) / (RES * 4)); a = small[max(0, r - 2):r + 3, max(0, c - 2):c + 3].reshape(-1, 3); return a.mean(0) if len(a) else np.array([128] * 3)
def walls(buf, ring, z0, z1, col, kind, seed, zt=None):
    r = np.asarray(ring)[:, :2]; a, b = r[:-1], r[1:]; L = np.hypot(*(b - a).T); keep = L > .15; a, b, L = a[keep], b[keep], L[keep]; n = len(a)
    if not n: return
    st = np.concatenate([[0], np.cumsum(L)[:-1]]); x = np.stack([a[:, 0], b[:, 0], a[:, 0], b[:, 0]], -1).ravel(); y = np.stack([a[:, 1], b[:, 1], a[:, 1], b[:, 1]], -1).ravel()
    z = np.tile([z0 - 4, z0 - 4, z1, z1], n); v = local(x, y, z)
    att = np.zeros((n * 4, 8), 'float64'); att[:, 0] = np.stack([st * 0, L, st * 0, L], -1).ravel(); att[:, 1] = np.tile([-4, -4, z1 - z0, z1 - z0], n)
    att[:, 2] = np.repeat(L, 4); att[:, 3] = z1 - z0; att[:, 4:7] = col; att[:, 7] = kind * 32 + seed % 32
    buf.add(v, att, quads(n))
styled = collections.Counter(); ntier = nspire = 0; tops = []; skipped = 0; heights = collections.Counter()
for p, t in solid:
    p = p.simplify(.25); 
    if p.is_empty or p.geom_type != 'Polygon' or p.area < 12: continue
    p = Polygon(p.exterior if p.exterior.is_ccw else p.exterior.coords[::-1], p.interiors)
    k = key(p.centroid.x, p.centroid.y)
    if not k: skipped += 1; continue
    ex = np.asarray(p.exterior.coords); z0 = float(at(smooth, ex[:, 0], ex[:, 1]).min()); typ = t.get('building', t.get('building:part', 'yes'))
    h = num(t.get('height')); src = 'tag'; lid = None
    r0, r1 = int((B[3] - p.bounds[3]) / HR), int((B[3] - p.bounds[1]) / HR) + 1; c0, c1 = int((p.bounds[0] - B[0]) / HR), int((p.bounds[2] - B[0]) / HR) + 1
    m = rasterize([(p.buffer(-1) if p.buffer(-1).area > 8 else p, 1)], (r1 - r0, c1 - c0), transform=from_origin(B[0] + c0 * HR, B[3] - r0 * HR, HR, HR)).astype(bool)
    w = hag[r0:r1, c0:c1]
    if m.shape == w.shape and (m & HAVE[r0:r1, c0:c1]).sum() > 2: lid = float(np.percentile(w[m], 70))
    if not h and lid and lid > 2.2: h, src = lid, 'lidar'
    if not h and num(t.get('building:levels')): h, src = num(t['building:levels']) * 3.4 + 1, 'levels'
    house = typ in ('house', 'detached', 'residential', 'garage', 'shed', 'semidetached_house', 'hut', 'garages') or (typ == 'yes' and p.area < 260 and (h or 5) < 10)
    if not h: h, src = (5.5 if house else 7), 'guess'
    heights[src] += 1; slot = len(tops); tops.append((z0 + h, p)); zb = z0 + num(t.get('min_height')); z1 = z0 + h; sd = seedof(p); c = chunks[k]
    col = hexcol(t.get('building:colour'))
    if house: kind, base = 0, SIDE[sd % 6] if sd % 3 else BRICK[sd % 5]
    elif h > 60 or 'glass' in t.get('building:material', ''): kind, base = (3, GLASS[sd % 3]) if ('glass' in t.get('building:material', 'glass')) and sd % 3 else (2, STONE[sd % 5])
    elif p.area > 2500 and h < 14: kind, base = 4, STONE[sd % 5]
    else: kind, base = (1, BRICK[sd % 5]) if sd % 5 < 3 else (2, STONE[sd % 5])
    n = t.get('name', '')
    if typ in ('parking', 'garages') and p.area > 500: kind, base = 6, (188, 184, 176)
    if typ in ('warehouse', 'industrial', 'hangar') or (typ == 'yes' and p.area > 7000): kind, base = 7, [(196, 194, 188), (178, 170, 154), (206, 204, 200)][sd % 3]
    if typ in ('church', 'cathedral', 'chapel'): kind, base = 5, BRICK[sd % 5] if sd % 2 else STONE[sd % 5]
    for rx, k_, c_ in STYLE:
        if n and rx.search(n): kind, col = k_, c_; styled[n] += 1; break
    base = col or base
    W, R = (c['hwall'], c['hroof']) if house else (c['wall'], c['roof'])
    mr = p.minimum_rotated_rectangle
    if house and p.area < 420 and p.area / mr.area > .82 and mr.geom_type == 'Polygon':      # gabled roof
        q4 = np.asarray(mr.exterior.coords)[:4]
        if np.hypot(*(q4[1] - q4[0])) < np.hypot(*(q4[2] - q4[1])): q4 = np.roll(q4, -1, 0)
        if not Polygon(q4).exterior.is_ccw: q4 = q4[[1, 0, 3, 2]]
        half = np.hypot(*(q4[2] - q4[1])) / 2; rise = min(half * .62, 3.6); ze = max(z1 - rise * .75, z0 + 2.4); zr = ze + rise
        walls(W, np.vstack([q4, q4[:1]]), zb, ze, base, 0, sd)
        ma, mb = (q4[0] + q4[3]) / 2, (q4[1] + q4[2]) / 2; ov = (q4[1] - q4[0]) / max(np.hypot(*(q4[1] - q4[0])), .1) * .4; ma2, mb2 = ma - ov, mb + ov
        rp = np.array([q4[0], q4[1], mb2, ma2, q4[2], q4[3], mb2, ma2]); rz = np.array([ze - .2, ze - .2, zr, zr, ze - .2, ze - .2, zr, zr])
        R.add(local(rp[:, 0], rp[:, 1], rz), np.concatenate([uv(k, rp[:, 0], rp[:, 1]), np.full((8, 1), -1.)], 1), [0, 1, 2, 0, 2, 3, 4, 5, 7, 4, 7, 6])
        gp = np.array([q4[1], q4[2], mb, q4[3], q4[0], ma]); att = np.zeros((6, 8)); att[:, 4:7] = base; att[:, 7] = sd % 32; att[:, 2] = 1; att[:, 3] = 1; att[:, 1] = 1
        W.add(local(gp[:, 0], gp[:, 1], [ze, ze, zr] * 2), att, [0, 1, 2, 3, 4, 5]); continue
    # real massing: raised parts of the roof become their own blocks
    tiers = []; scan = m.shape == w.shape and lid is not None and src in ('lidar', 'tag') and not house and p.area > 420 and m.sum() > 90 and not t.get('min_height') and (src == 'lidar' or lid > h * .45)
    if scan:
        def raised(mask, lo, depth):
            hi = ndi.binary_opening(mask & (w > lo + 4.2), iterations=1); lab, cnt = ndi.label(hi)
            for q in range(1, cnt + 1):
                r = lab == q
                if r.sum() < 28: continue
                zt = float(np.percentile(w[r], 45 if depth < 2 else 60)); g = [shape(a) for a, v in shapes(r.astype('uint8'), r, transform=from_origin(B[0] + c0 * HR, B[3] - r0 * HR, HR, HR)) if v]
                for a in flat(unary_union(g).buffer(1.2, join_style=2).buffer(-1, join_style=2).simplify(2.2).intersection(p)):
                    if a.area > 110: tiers.append((Polygon(a.exterior if a.exterior.is_ccw else a.exterior.coords[::-1]), lo, zt))
                if depth < 2: raised(r, zt, depth + 1)
        lo = max(3.2, float(np.percentile(w[m], 22))); raised(m, lo, 0)
        if tiers and max(a.area for a, _, _ in tiers) > .8 * p.area: big_ = max(tiers, key=lambda q: q[0].area); lo = big_[2]; tiers = [q for q in tiers if q is not big_ and q[1] >= lo - 1]
        if tiers:
            if src == 'tag': k9 = h / max(q[2] for q in tiers); tiers = [(a, u * k9 if u > lo else u, v * k9) for a, u, v in tiers]
            z1 = z0 + lo; tops[slot] = (z1, p); ntier += len(tiers)
            for a, u, v in tiers:
                walls(W, a.exterior.coords, z0 + u + 4, z0 + v + .7, base, kind if v - u > 5 or kind in (6, 7) else 5, sd); v2 = np.asarray(a.exterior.coords)[:-1, :2]; ix = earcut.triangulate_float64(v2, np.array([len(v2)], 'uint32'))
                R.add(local(v2[:, 0], v2[:, 1], np.full(len(v2), z0 + v)), np.concatenate([uv(k, v2[:, 0], v2[:, 1]), np.full((len(v2), 1), -1. if v < 38 else float(min(200, max(70, np.mean(base) * .8))))], 1), ix); tops.append((z0 + v, a))
    if typ in ('church', 'cathedral') and lid and m.shape == w.shape:
        pkv = float(np.max(np.where(m, w, 0)))
        if lid + 6 < pkv < 80:                       # steeple where the scan peaks
            rr, cc = np.unravel_index(np.argmax(np.where(m, w, 0)), w.shape); x, y = B[0] + (c0 + cc + .5) * HR, B[3] - (r0 + rr + .5) * HR; f = max(pkv * .62, lid); sq = np.array([[x - 2.4, y - 2.4], [x + 2.4, y - 2.4], [x + 2.4, y + 2.4], [x - 2.4, y + 2.4]])
            walls(W, np.vstack([sq, sq[:1]]), z0 + 4, z0 + f, base, 5, sd); a = np.vstack([sq, [[x, y]]]); R.add(local(a[:, 0], a[:, 1], np.array([z0 + f] * 4 + [z0 + pkv + 2])), np.concatenate([a * 0, np.full((5, 1), 92.)], 1), [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4]); nspire += 1
    for ring in [p.exterior, *p.interiors]: walls(W, ring.coords, zb, z1 + (0 if house else .8), base, kind, sd)
    rings = [np.asarray(r.coords)[:-1, :2] for r in [p.exterior, *p.interiors]]; v2 = np.vstack(rings); idx = earcut.triangulate_float64(v2, np.cumsum([len(r) for r in rings]).astype('uint32'))
    grey = -1. if z1 - z0 < 38 else float(min(200, max(70, np.mean(base) * .8)))       # tall roofs lean in the photo, so paint them
    R.add(local(v2[:, 0], v2[:, 1], np.full(len(v2), z1)), np.concatenate([uv(k, v2[:, 0], v2[:, 1]), np.full((len(v2), 1), grey)], 1), idx)
    if h > 24 and p.area > 350 and not tiers and kind not in (5, 6, 7):                                                   # plant room on the roof
        core = affinity.scale(mr, .42, .42)
        if core.within(p): r = core.exterior.coords if core.exterior.is_ccw else core.exterior.coords[::-1]; walls(W, r, z1 + 3.9, z1 + 4.2, tuple(np.array(base) * .8), 5, sd); v2 = np.asarray(r)[:-1]; R.add(local(v2[:, 0], v2[:, 1], np.full(4, z1 + 4.2)), np.concatenate([uv(k, v2[:, 0], v2[:, 1]), np.full((4, 1), 120.)], 1), [0, 1, 2, 0, 2, 3])
REP['tiers'], REP['spires'], REP['styled'] = ntier, nspire, dict(styled); REP['heights'] = dict(heights); REP['outside'] = skipped

# bridges: decks at the scanned height, textured from the photo
nb = 0
W_ = {'motorway': 14, 'motorway_link': 7, 'trunk': 14, 'primary': 13, 'secondary': 12, 'tertiary': 11, 'residential': 9, 'unclassified': 9, 'service': 6, 'footway': 4, 'cycleway': 4, 'path': 4, 'pedestrian': 6}
KB = [l for l, t in bridges if 'Kerrey' in t.get('name', '')]
if KB:
    j = linemerge([snap(l, unary_union([k for k in KB if k is not l]), 1.5) for l in KB]) if len(KB) > 1 else KB[0]; j = max(j.geoms, key=lambda g: g.length) if hasattr(j, 'geoms') else j
    kt = next(t for l, t in bridges if 'Kerrey' in t.get('name', '')); bridges = [(l, t) for l, t in bridges if 'Kerrey' not in t.get('name', '')] + [(j, kt)]
PY = [m[2] for m in misc if m[1].get('bridge:support') == 'pylon' and m[2]]
bw = unary_union([p.buffer(0) for p in water]) if water else Polygon()
kerrey = None
for l, t in bridges:
    if l.length < 12: continue
    lanes = num(t.get('lanes')); wd = num(t.get('width')) or (lanes * 3.7 + 2.5 if lanes else W_.get(t.get('highway'), 5))
    n = max(2, int(l.length / 12) + 1); P = np.array([l.interpolate(d).coords[0] for d in np.linspace(0, l.length, n)]); g0, g1 = float(at(smooth, *P[0])), float(at(smooth, *P[-1])); f = np.linspace(0, 1, n)
    deck = np.maximum(g0 + (g1 - g0) * f, at(np.where(HAVE, dsm, dtm), P[:, 0], P[:, 1])); deck = ndi.median_filter(deck, 7, mode='nearest'); deck = np.minimum(deck, np.maximum(g0, g1) + 16)
    if 'Kerrey' in t.get('name', ''): 
        wd = 6
        if kerrey is None or l.length > kerrey[0].length: kerrey = (l, None)
        rise = 19 * np.clip(np.minimum(f, 1 - f) * 3.2, 0, 1); deck = np.maximum(deck, np.minimum(g0, g1) + rise)
    deck = ndi.gaussian_filter1d(deck, 1.2, mode='nearest'); d = np.gradient(P, axis=0); nrm = np.stack([-d[:, 1], d[:, 0]], -1) / np.hypot(*d.T)[:, None] * wd / 2; A, C = P + nrm, P - nrm
    k = key(*P[n // 2]); 
    if not k: continue
    c = chunks[k]; x = np.concatenate([A[:, 0], C[:, 0]]); y = np.concatenate([A[:, 1], C[:, 1]]); i = np.arange(n - 1)
    c['roof'].add(local(x, y, np.tile(deck + .4, 2)), np.concatenate([uv(k, x, y) * 0, np.full((2 * n, 1), 150. if t.get('highway') in ('footway', 'cycleway', 'path', 'pedestrian') else 105.)], 1), np.stack([i, i + n, i + 1, i + 1, i + n, i + n + 1], -1).ravel())
    for S in (A, C[::-1]):
        dz = deck if S is A else deck[::-1]; m = len(S) - 1; q4 = np.stack([S[:-1], S[1:], S[:-1], S[1:]], 1).reshape(-1, 2); z = np.stack([dz[:-1] - 1.3, dz[1:] - 1.3, dz[:-1] + 1, dz[1:] + 1], 1).ravel()
        att = np.zeros((m * 4, 8)); att[:, 1:4] = 1; att[:, 4:7] = (168, 164, 158); att[:, 7] = 5 * 32; c['wall'].add(local(q4[:, 0], q4[:, 1], z), att, quads(m))
    for j in range(2, n - 2, 4):                                                    # piers
        if deck[j] - at(smooth, *P[j]) > 4 and wd > 6: r = Point(P[j]).buffer(1.6, 2).exterior.coords; walls(c['wall'], r if Polygon(r).exterior.is_ccw else r[::-1], float(at(smooth, *P[j])), deck[j] - 1, (150, 146, 140), 5, 1)
    nb += 1
# Bob Kerrey Pedestrian Bridge: two leaning masts and their cables, from published dimensions
cables = []
if kerrey:
    l = kerrey[0]; over = l.intersection(bw); over = max(over.geoms, key=lambda g: g.length) if hasattr(over, 'geoms') and len(over.geoms) else over
    a, b = (l.project(Point(over.coords[0])), l.project(Point(over.coords[-1]))) if not over.is_empty and over.geom_type == 'LineString' else (l.length * .3, l.length * .7)
    if len(PY) >= 2: a, b = sorted(l.project(Point(q)) for q in PY[:2]); pyl = sorted((np.array(q) for q in PY[:2]), key=lambda q: l.project(Point(q)))
    a, b = sorted((a, b)); mid = (a + b) / 2; span = b - a if len(PY) >= 2 else min(154, (b - a) * .9); zw = float(at(smooth, *l.interpolate(mid).coords[0])); dz = zw + 17
    k = key(*l.interpolate(mid).coords[0]); REP['bridge'] = [l.length, a, b, zw]
    for s, sg in ((mid - span / 2, 1), (mid + span / 2, -1)):
        p0 = np.array(l.interpolate(s).coords[0]); q0 = np.array(l.interpolate(s + 5).coords[0]); d = (q0 - p0) / np.hypot(*(q0 - p0)); nn = np.array([-d[1], d[0]]); base = pyl[0 if sg > 0 else 1] if len(PY) >= 2 else p0 + nn * 5 * sg; top = base + nn * 0 - d * 0; H = 64
        r = Point(base).buffer(2.2, 2).exterior.coords; walls(chunks[k]['wall'], r if Polygon(r).exterior.is_ccw else r[::-1], zw, zw + H, (214, 214, 212), 5, 1)
        for off in np.linspace(-span * .48, span * .48, 21):
            if abs(off) < 6: continue
            e = np.array(l.interpolate(np.clip(s + off, 0, l.length)).coords[0]); cables += [local(base[0], base[1], zw + H - 2 - abs(off) * .12).tolist(), local(e[0], e[1], dz).tolist()]
REP['bridges'] = nb

# trees from the height scan, where the photo is green
occ = rasterize([(p.buffer(2.5), 1) for p, _ in solid] + [(l.buffer(9), 1) for l, _ in bridges] + [(p, 1) for p in water], hag.shape, transform=from_origin(B[0], B[3], HR, HR)).astype(bool)
nd = np.zeros(hag.shape); st = int(HR / RES); r_ = int(PAD / HR); sub = ndi.uniform_filter(ndvi, 3); yy, xx = np.mgrid[0:int(NY * CH / HR), 0:int(NX * CH / HR)]
nd[r_:r_ + yy.shape[0], r_:r_ + xx.shape[1]] = sub[np.minimum((yy * HR / RES / NS + 1).astype(int), sub.shape[0] - 1), np.minimum((xx * HR / RES / NS + 1).astype(int), sub.shape[1] - 1)]
canopy = np.where((hag > 3) & (hag < 32) & ~occ & (nd > .08), hag, 0); pk = (canopy == ndi.maximum_filter(canopy, 5)) & (canopy > 3.5)
rr, cc = np.nonzero(pk); nt = 0
for r, c in zip(rr, cc):
    x, y = B[0] + (c + .5) * HR, B[3] - (r + .5) * HR; k = key(x, y)
    if k: chunks[k]['tree'].append((x, y, float(smooth[r, c]), float(canopy[r, c]), *np.clip(np.minimum(colour(Point(x, y)), 120) * .45 + np.array([58, 74, 38]) * .55, 20, 130))); nt += 1
REP['trees'] = nt

def pack(name, arrays, extra):
    head, blob = {}, b''
    for n, a in arrays.items(): head[n] = [a.dtype.name, len(blob), a.size]; blob += a.tobytes(); blob += b'\0' * (-len(blob) % 4)
    j = json.dumps({**extra, 'arrays': head}, separators=(',', ':')).encode(); j += b' ' * (-(len(j) + 4) % 4); open(f'{OUT}/{name}.bin.gz', 'wb').write(gzip.compress(len(j).to_bytes(4, 'little') + j + blob, 9, mtime=0))
idx, tris = [], collections.Counter(); G = 25
for j in range(NY):
    for i in range(NX):
        k = (i, j); c = chunks[k]; X, Y = centre(k); o = local(X, Y, float(at(smooth, X, Y))); A = {}
        g = np.linspace(0, 1, G); u, v = np.meshgrid(g, g); x, y = X0 + (i + u) * CH, Y1 - (j + v) * CH; z = at(smooth, x, y); V = local(x.ravel(), y.ravel(), z.ravel())
        e = np.concatenate([np.arange(G), np.arange(G) * G + G - 1, np.arange(G)[::-1] + G * (G - 1), np.arange(G)[::-1] * G]); S = V[e] - [0, 25, 0]; U = np.stack([u.ravel(), v.ravel()], -1); q0 = np.arange((G - 1) * G).reshape(G - 1, G)[:, :-1].ravel()
        I = np.stack([q0, q0 + G, q0 + 1, q0 + 1, q0 + G, q0 + G + 1], -1).ravel(); n = len(e); a = np.arange(n - 1); I2 = np.stack([e[a], e[a + 1], G * G + a, G * G + a, e[a + 1], G * G + a + 1], -1).ravel()
        put = lambda n, V: A.__setitem__(n, np.round((V - o) / Q).clip(-32767, 32767).astype('int16'))
        put('gp', np.vstack([V, S])); A['gu'] = np.round(np.vstack([U, U[e]]) * 65535).astype('uint16'); A['gi'] = np.concatenate([I, I2]).astype('uint16'); tris['ground'] += len(A['gi']) // 3
        for n, b in (('w', c['wall']), ('hw', c['hwall'])):
            if b.n: V, T, I = np.vstack(b.v), np.vstack(b.a), np.concatenate(b.i); put(n + 'p', V); A[n + 'a'] = np.round(T[:, :4] * 20).clip(-32767, 32767).astype('int16'); A[n + 'c'] = np.round(T[:, 4:]).clip(0, 255).astype('uint8'); A[n + 'i'] = I; tris[n] += len(I) // 3
        for n, b in (('r', c['roof']), ('hr', c['hroof'])):
            if b.n: V, T, I = np.vstack(b.v), np.vstack(b.a), np.concatenate(b.i); put(n + 'p', V); A[n + 'u'] = np.round(T[:, :2].clip(0, 1) * 65535).astype('uint16'); A[n + 'g'] = np.round(T[:, 2].clip(-1, 255) + 1).clip(0, 255).astype('uint8'); A[n + 'i'] = I; tris[n] += len(I) // 3
        if c['tree']: T = np.array(c['tree']); put('tp', local(T[:, 0], T[:, 1], T[:, 2])); A['th'] = np.round(T[:, 3] * 8).clip(0, 255).astype('uint8'); A['tc'] = T[:, 4:].astype('uint8')
        name = f'{i}_{j}'; pack(name, A, {'o': o.tolist()}); idx.append({'n': name, 'o': [round(float(q), 2) for q in o]})
        im = view[j * TEX:(j + 1) * TEX, i * TEX:(i + 1) * TEX]; ktx(im, name + '_2'); ktx(np.asarray(Image.fromarray(im).resize((1024, 1024), Image.LANCZOS)), name + '_1')
REP['tris'] = dict(tris)
# water surface
WV, WI, nw = [], [], 0
for p in flat(bw.intersection(AREA)) if not bw.is_empty else []:
    if p.area < 1500: continue
    p = p.simplify(1.5); rg = [np.asarray(r.coords)[:-1, :2] for r in [p.exterior, *p.interiors]]; v2 = np.vstack(rg); m = rasterize([(p, 1)], dtm.shape, transform=from_origin(B[0], B[3], HR, HR)).astype(bool)
    if m.sum() < 5: continue
    z = float(np.percentile(smooth[m], 30)) + .5; ii = earcut.triangulate_float64(v2, np.cumsum([len(r) for r in rg]).astype('uint32')); WV.append(local(v2[:, 0], v2[:, 1], np.full(len(v2), z))); WI.append(ii + nw); nw += len(v2)
REP['water_vertices'] = nw
# distant backdrop: the metro at 4 m per pixel
BS, BN, BT = 8192, 3, 2048; bx, by = (X0 + X1) / 2 - BS * 1.5, (Y0 + Y1) / 2 + BS * 1.5; back = []; BB = (bx, by - BS * BN, bx + BS * BN, by)
far = newest(items('naip', BB)); yrs = [q for q in far if (q[0]['properties'].get('datetime') or '') > '2022']; it2 = items('3dep-seamless', BB, lambda f: f['properties'].get('gsd') == 10)
el = mosaic(it2, 'data', BB, 32, [1], Resampling.bilinear)[0]; el[np.isnan(el)] = np.nanmedian(el); el = ndi.gaussian_filter(el, 1) + np.nan_to_num(REP['dtm_minus_seamless'])
for j in range(BN):
    for i in range(BN):
        b = (bx + i * BS, by - (j + 1) * BS, bx + (i + 1) * BS, by - j * BS); hit = [q for q in yrs if box(*q[0]['bbox']).intersects(box(*(lambda w: (min(w[0][0], w[2][0]), min(w[0][1], w[1][1]), max(w[1][0], w[3][0]), max(w[2][1], w[3][1])))([wgs.transform(x, y) for y in (b[1], b[3]) for x in (b[0], b[2])])))]
        ph = mosaic(hit, 'image', b, BS / BT, [1, 2, 3], Resampling.average, nod=0, dt='uint8', small=True); ktx(grade(ph.astype('float32')), f'far_{i}_{j}', 140)
        g = np.linspace(0, 1, 33); u, v = np.meshgrid(g, g); x, y = bx + (i + u) * BS, by - (j + v) * BS; z = ndi.map_coordinates(el, [((by - y) / 32 - .5).ravel(), ((x - bx) / 32 - .5).ravel()], order=1, mode='nearest')
        inside = ((x > X0 + 5) & (x < X1 - 5) & (y > Y0 + 5) & (y < Y1 - 5)).ravel(); z = z - 6 - inside * 30; back.append(local(x.ravel(), y.ravel(), z).round(1).ravel().tolist())
# lookup table of ground and roof heights, 4 m per cell
hw, hh = NX * CH // 4, NY * CH // 4; xx, yy = np.meshgrid(X0 + 2 + np.arange(hw) * 4., Y1 - 2 - np.arange(hh) * 4.); hm = at(smooth, xx.ravel(), yy.ravel()).reshape(hh, hw)
tops.sort(key=lambda q: q[0]); hm = np.maximum(hm, rasterize([(p, z) for z, p in tops], hm.shape, transform=from_origin(X0, Y1, 4, 4), fill=0, all_touched=True, dtype='float32'))
hm = local(xx.ravel(), yy.ravel(), hm.ravel())[:, 1]; hm = np.round((hm + 100) * 10).clip(0, 65535).astype('uint16')
C = local([X0, X1, X1, X0], [Y1, Y1, Y0, Y0], [300] * 4)
pack('extra', {'hm': hm, **({'wp': np.vstack(WV).astype('float32'), 'wi': np.concatenate(WI).astype('uint32')} if nw else {}), 'fp': np.array(back, 'float32'), 'cp': np.array(cables, 'float32').ravel()}, {})
for q in jobs: q.result()
json.dump({'hm': [hw, hh], 'chunks': idx, 'q': Q, 'size': CH, 'corners': C[:, [0, 2]].round(1).tolist(), 'far': BN, 'photo': 'USDA NAIP ' + str(naip[0][0]['properties'].get('datetime'))[:4]}, open(f'{OUT}/index.json', 'w'))
REP['bytes'] = sum(os.path.getsize(f'{OUT}/{f}') for f in os.listdir(OUT)); json.dump(REP, open('/tmp/report.json', 'w'), indent=1, default=str)
