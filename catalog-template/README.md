# Hub catalog

The listings of the [community hub](https://github.com/buchochelliq-labs/community-hub):
every namespace, tool and version, as YAML, under change control. The hub's
website indexes this repository and serves search over it. The ecosystems'
own registries (IntentumDiff's `registry.yaml`, rs-rich's signed index) are
written from it.

```
tags.yaml                                 the tag vocabulary
namespaces/<ns>/namespace.yaml            owners, maintainers (GitHub logins), review policy, recommends
namespaces/<ns>/tools/<id>.yaml           a listing: name, summary, kind, tags, tier, where releases come from
namespaces/<ns>/tools/<id>.lock.yaml      its versions, vetted: written only by the release sync, append-only
```

## Releasing a version

Do not edit a lock file. Push a SemVer tag matching the listing's
`releases.tag` (e.g. `v1.2.0`) to your tool's repo, and publish a GitHub
Release with the files matching `releases.assets`. Put what the version
requires, provides and may do in `.hub/tool.yaml` in your repo at that commit:

```yaml
requires: {abi: "1.0"}
capabilities: [{kind: transform, name: upcase}]
permissions: [ansi-output]
```

The release sync (`.github/workflows/release-sync.yml`) then:

1. finds the tag;
2. downloads and hashes the files, checking them against GitHub's digests;
3. reads the manifest at the tagged commit;
4. opens a pull request that appends the version to the lock.

## Changing a listing

Use the hub's Submit page, or open a pull request here. `catalog check`
validates the change and says who must approve it. The `hub/review` status
passes once they have, and merging publishes.
