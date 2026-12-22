# Benchmarks

`yarn bench` compares this checkout with a published version, after `yarn build`. It writes a synthetic API from a seed, generates and compiles it with both builds, and measures them by turns. A quick run takes about a minute.

```sh
yarn bench                          # this checkout against 7.1.4
yarn bench --full                   # 2100 routes and more rounds
yarn bench --only http              # or generation, process
yarn bench --before 7.1.2 --after 7.1.4
yarn bench --check                  # what CI runs
```

A change counts when its 95% interval stays clear of zero. If two runs of the same build differ by more than 3%, the machine is too busy to measure on.

`--check` compares only sizes, memory, allocations and the number of regular expressions a request runs. It fails when one is more than 3% above the published version. These barely depend on the machine.

## Same behavior as the published version

`tests/differential` validates random inputs against random models with this checkout and with the published runtime. Results, errors, their order and changes to the input all have to match. The spec runs 40 seeds. To run others:

```sh
cd tests
DIFFERENTIAL_SEED=1000 DIFFERENTIAL_RUNS=500 NODE_ENV=tsoa_test yarn mocha differential/validation.spec.ts --timeout 0
```

Add a seed that finds a difference to `savedSeeds` in the spec. After a release that changes behavior on purpose, raise the version of `tsoa-runtime-published` in `tests/package.json`.
