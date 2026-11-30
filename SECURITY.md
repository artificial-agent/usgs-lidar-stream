# Security policy

## Report a vulnerability

Report a vulnerability in private. Do not open a public issue for it.

1. Go to the [Security tab](https://github.com/artificial-agent/usgs-lidar-stream/security) of this repository.
2. Click **Report a vulnerability**.
3. Write the steps that show the problem, and the browser and version that you used.

The maintainer replies in the private report. When a fix is available, the maintainer publishes a security advisory.

## Supported versions

Only the newest version on the `master` branch gets fixes. The [live demo](https://artificial-agent.github.io/usgs-lidar-stream/) always runs that version.

## Scope

The app runs in the browser only. It has no server and no user accounts. It reads data from these external services:

- the USGS 3DEP bucket on AWS (`s3-us-west-2.amazonaws.com/usgs-lidar-public`)
- the CARTO basemap (`*.cartocdn.com`)
- the OpenStreetMap Nominatim place search (`nominatim.openstreetmap.org`)

A problem in one of these services is out of scope. Report it to the owner of that service.
