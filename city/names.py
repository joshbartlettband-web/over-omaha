import json,urllib.request,urllib.parse
b='41.233,-95.968,41.287,-95.902'
q=f'[out:json][timeout:120];(way["building"]["name"]({b});relation["building"]["name"]({b});way["building"~"church|cathedral|stadium|train_station|museum"]({b}););out tags bb;'
r=json.loads(urllib.request.urlopen(urllib.request.Request('https://overpass-api.de/api/interpreter',urllib.parse.urlencode({'data':q}).encode(),{'User-Agent':'over-omaha city builder'}),timeout=180).read())['elements']
for e in sorted(r,key=lambda e:-(e['bounds']['maxlat']-e['bounds']['minlat'])*(e['bounds']['maxlon']-e['bounds']['minlon'])):
    t=e['tags'];d=e['bounds'];print('N|',t.get('name'),'|',t.get('building'),'|',round((d['maxlat']-d['minlat'])*111e3),'x',round((d['maxlon']-d['minlon'])*83.7e3),'|',t.get('building:levels',''),t.get('building:material',''),t.get('building:colour',''))
