"""Generate the material plans from a local vanilla Java 1.21.1 server jar."""

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

# The helper is source code for this generator. Leave generated files together.
sys.dont_write_bytecode = True

from vanilla_recipe_source import read_recipe_candidates


ROOT = Path(__file__).resolve().parents[3]
CATALOG = ROOT / "packages/planners/src/material-catalog.json"
SERVER_SHA1 = "59353fb40c36d304f2035d51e7d6e6baa98dc05c"
PLAN_COUNT = 1000
OLD_GROUP_METHODS = {
    "dyeplan": "crafting",
    "stonecut": "stonecutting",
    "smeltplan": "smelting",
    "redstoneplan": "crafting",
    "woodplan": "crafting",
    "provisionsplan": "crafting",
    "ornamentplan": "crafting",
    "utilityplan": "crafting",
}


def existing_plans():
    # Run the existing planners for one batch so the exclusion follows their
    # behavior and does not depend on the formatting of their recipe tables.
    source = """
        import { Command } from 'commander';
        const plans = [];
        for (const [group, method] of Object.entries(JSON.parse(process.argv[1]))) {
          const module = await import(`./packages/planners/src/${group}-tools.js`);
          const register = module[`register${group[0].toUpperCase()}${group.slice(1)}Tools`];
          const program = new Command().exitOverride();
          register(program, { print({ result }) {
            const station = group === 'ornamentplan' && result.output.endsWith('_glazed_terracotta')
              ? 'smelting' : method;
            plans.push([station, result.output, result.produced, result.ingredients]);
          } });
          for (const command of program.commands[0].commands) {
            program.parse([group, command.name(), '1'], { from: 'user' });
          }
        }
        console.log(JSON.stringify(plans));
    """
    output = subprocess.check_output(
        ["node", "--input-type=module", "--eval", source, json.dumps(OLD_GROUP_METHODS)],
        cwd=ROOT,
        text=True,
    )
    return {plan_key(*plan) for plan in json.loads(output)}


def plan_key(method, output, yield_count, ingredients):
    return method, output, yield_count, tuple(sorted(ingredients.items()))


def cli_id(recipe_id):
    return re.sub(r"[^a-z0-9]+", "-", recipe_id).strip("-")


def select_plans(candidates, covered):
    distinct = []
    seen_plans = set(covered)
    for recipe_id, method, output, yield_count, ingredients in candidates:
        key = plan_key(method, output, yield_count, ingredients)
        if key in seen_plans:
            continue
        seen_plans.add(key)
        distinct.append((cli_id(recipe_id), method, output, yield_count, ingredients))

    # Prefer a recipe whose ID matches its output, then broaden coverage before
    # including more routes to the same item.
    first_paths = []
    extra_paths = []
    seen_outputs = set()
    for row in sorted(distinct, key=lambda row: (row[0] != cli_id(row[2]), row[0])):
        output_at_station = (row[1], row[2])
        (extra_paths if output_at_station in seen_outputs else first_paths).append(row)
        seen_outputs.add(output_at_station)

    selected = (first_paths + extra_paths)[:PLAN_COUNT]
    if len(selected) != PLAN_COUNT:
        raise ValueError(f"Expected {PLAN_COUNT} distinct new recipe plans; found {len(selected)}")
    if len({row[0] for row in selected}) != PLAN_COUNT:
        raise ValueError("The selected plans contain a duplicate CLI recipe ID")
    return sorted(selected)


def format_catalog(plans):
    return subprocess.check_output(
        [str(ROOT / "node_modules/.bin/biome"), "format", f"--stdin-file-path={CATALOG.relative_to(ROOT)}"],
        cwd=ROOT,
        input=json.dumps(plans),
        text=True,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("server_jar", type=Path)
    parser.add_argument("--check", action="store_true", help="compare the generated catalog with the tracked file")
    args = parser.parse_args()

    try:
        with args.server_jar.open("rb") as jar:
            if hashlib.file_digest(jar, "sha1").hexdigest() != SERVER_SHA1:
                raise ValueError("Expected the official Minecraft Java 1.21.1 server jar")
        plans = select_plans(read_recipe_candidates(args.server_jar), existing_plans())
        formatted = format_catalog(plans).encode("utf-8")
        if args.check:
            if CATALOG.read_bytes() != formatted:
                raise ValueError(f"{CATALOG.relative_to(ROOT)} differs from the generated catalog")
        else:
            CATALOG.write_bytes(formatted)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{error}\n")

    methods = Counter(row[1] for row in plans)
    counts = ", ".join(f"{method} {count}" for method, count in sorted(methods.items()))
    print(f"{len(plans)} material plans ({counts})")


if __name__ == "__main__":
    main()
