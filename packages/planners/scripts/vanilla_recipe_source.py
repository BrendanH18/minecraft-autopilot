"""Read item quantities from the vanilla Java 1.21.1 server data pack."""

from collections import Counter
from functools import cache
from io import BytesIO
import json
from zipfile import ZipFile


SERVER_ENTRY = "META-INF/versions/1.21.1/server-1.21.1.jar"
DATA_PREFIX = "data/minecraft/"
COOKING_METHODS = {"smelting", "blasting", "smoking", "campfire_cooking"}


def _read_data(pack, folder):
    prefix = f"{DATA_PREFIX}{folder}/"
    return {
        path[len(prefix):-5]: json.loads(pack.read(path))
        for path in sorted(pack.namelist())
        if path.startswith(prefix) and path.endswith(".json")
    }


def _vanilla_id(location):
    return location.removeprefix("minecraft:")


def _ingredient_selector(tags):
    @cache
    def resolve_tag(tag):
        items = []
        for entry in tags[tag]["values"]:
            reference = _vanilla_id(entry.removeprefix("#"))
            if entry.startswith("#"):
                items.extend(resolve_tag(reference))
            else:
                items.append(reference)
        return tuple(dict.fromkeys(items))

    def select(ingredient, output):
        alternatives = ingredient if isinstance(ingredient, list) else [ingredient]
        items = []
        for alternative in alternatives:
            if "item" in alternative:
                items.append(_vanilla_id(alternative["item"]))
            else:
                items.extend(resolve_tag(_vanilla_id(alternative["tag"])))
        # Prefer a material change, then oak for recipes that accept many woods.
        # Some recipes (such as smithing template duplication) require an original.
        return min(items, key=lambda item: (item == output, not item.startswith("oak_")))

    return select


def _recipe_ingredients(recipe):
    kind = _vanilla_id(recipe["type"])
    if kind == "crafting_shaped":
        return "crafting", [recipe["key"][cell] for row in recipe["pattern"] for cell in row if cell != " "]
    if kind == "crafting_shapeless":
        return "crafting", recipe["ingredients"]
    if kind == "stonecutting" or kind in COOKING_METHODS:
        return kind, [recipe["ingredient"]]
    if kind == "smithing_transform":
        return "smithing", [recipe[slot] for slot in ("template", "base", "addition")]
    return None


def read_recipe_candidates(server_jar):
    """Yield one (recipe ID, method, output ID, batch yield, concrete inputs) per recipe."""
    with ZipFile(server_jar) as bundle:
        with ZipFile(BytesIO(bundle.read(SERVER_ENTRY))) as server:
            recipes = _read_data(server, "recipe")
            select = _ingredient_selector(_read_data(server, "tags/item"))

    for recipe_id, recipe in recipes.items():
        ingredients = _recipe_ingredients(recipe)
        if ingredients is None:
            continue
        method, slots = ingredients
        result = recipe["result"]
        output = _vanilla_id(result["id"])
        inputs = Counter(select(slot, output) for slot in slots)
        yield recipe_id, method, output, result.get("count", 1), dict(sorted(inputs.items()))
