import os, requests
TOKEN = os.environ["BAND_TOKEN"]
r = requests.get("https://openapi.band.us/v2.1/bands",
                 params={"access_token": TOKEN})
print(r.json())