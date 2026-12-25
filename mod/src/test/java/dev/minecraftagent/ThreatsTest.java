package dev.minecraftagent;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import net.minecraft.entity.boss.dragon.EnderDragonEntity;
import net.minecraft.entity.mob.GhastEntity;
import net.minecraft.entity.mob.HoglinEntity;
import net.minecraft.entity.mob.MagmaCubeEntity;
import net.minecraft.entity.mob.PhantomEntity;
import net.minecraft.entity.mob.ShulkerEntity;
import net.minecraft.entity.mob.SlimeEntity;
import net.minecraft.entity.mob.ZombieEntity;
import net.minecraft.entity.passive.CowEntity;
import net.minecraft.entity.passive.IronGolemEntity;
import net.minecraft.entity.passive.WolfEntity;
import org.junit.jupiter.api.Test;

class ThreatsTest {
    @Test
    void everyVanillaMonsterIsHostileAndNeutralAnimalsAreNot() {
        for (Class<?> mob : List.of(
                ZombieEntity.class,
                SlimeEntity.class,
                MagmaCubeEntity.class,
                PhantomEntity.class,
                GhastEntity.class,
                HoglinEntity.class,
                ShulkerEntity.class,
                EnderDragonEntity.class)) assertTrue(Threats.hostile(mob), mob.getName());
        for (Class<?> mob : List.of(WolfEntity.class, IronGolemEntity.class, CowEntity.class))
            assertFalse(Threats.hostile(mob), mob.getName());
    }
}
