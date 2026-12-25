package dev.minecraftagent;

import java.util.List;
import java.util.function.Predicate;
import net.minecraft.client.network.ClientPlayerEntity;
import net.minecraft.entity.mob.MobEntity;
import net.minecraft.entity.mob.Monster;

/** Hostile mobs near the player. Slimes, phantoms, ghasts, hoglins and shulkers are monsters but not HostileEntity. */
final class Threats {
    private Threats() {}

    static boolean hostile(Class<?> mob) {
        return Monster.class.isAssignableFrom(mob);
    }

    static List<MobEntity> near(ClientPlayerEntity player, double range, Predicate<MobEntity> filter) {
        return player.clientWorld.getEntitiesByClass(
                MobEntity.class,
                player.getBoundingBox().expand(range),
                mob -> hostile(mob.getClass()) && mob.isAlive() && filter.test(mob));
    }
}
