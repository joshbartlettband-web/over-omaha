import json,urllib.request,urllib.parse,re,traceback
B=[-95.965,41.235,-95.905,41.285];out={}
def get(u,d=None,h={}):
    r=urllib.request.Request(u,data=d,headers={'User-Agent':'over-omaha city builder (github.com/joshbartlettband-web/over-omaha)',**h});return urllib.request.urlopen(r,timeout=180).read()
def tryit(n,f):
    try: out[n]=f()
    except Exception as e: out[n]='ERR '+repr(e)[:300]
def stac(c):
    q=json.dumps({'collections':[c],'bbox':B,'limit':100}).encode()
    r=json.loads(get('https://planetarycomputer.microsoft.com/api/stac/v1/search',q,{'Content-Type':'application/json'}))
    return [{'id':f['id'],'date':f['properties'].get('datetime') or f['properties'].get('start_datetime'),'gsd':f['properties'].get('gsd'),'assets':list(f['assets'])[:4]} for f in r['features']]
for c in ['naip','3dep-lidar-dsm','3dep-lidar-dtm','3dep-lidar-hag','ms-buildings']: tryit(c,lambda:stac(c))
def ept():
    x=get('https://raw.githubusercontent.com/hobuinc/usgs-lidar/master/boundaries/resources.geojson');j=json.loads(x)
    return [f['properties'] for f in j['features'] if re.search(r'NE_|Nebr|Omaha|Douglas|IA_',json.dumps(f['properties']))][:60]
tryit('ept',ept)
def osm():
    q='[out:json][timeout:170];(way["building"](%s);relation["building"](%s);way["building:part"](%s););out tags bb;'%((f'{B[1]},{B[0]},{B[3]},{B[2]}',)*3)
    e=json.loads(get('https://overpass-api.de/api/interpreter',urllib.parse.urlencode({'data':q}).encode()))['elements'];T=[x.get('tags',{}) for x in e]
    tall=sorted([(float(re.sub('[^0-9.]','',t['height']) or 0),t.get('name')) for t in T if 'height' in t],key=lambda a:-a[0])[:25]
    return {'n':len(e),'height':sum('height' in t for t in T),'levels':sum('building:levels' in t for t in T),'parts':sum('building:part' in t for t in T),'tall':tall}
tryit('osm',osm)
json.dump(out,open('city/probe.json','w'),indent=1)
