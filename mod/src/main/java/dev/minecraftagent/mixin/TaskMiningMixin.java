package dev.minecraftagent.mixin;

import dev.minecraftagent.AgentClient;
import net.minecraft.client.MinecraftClient;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/** A task advances only the exact block selected by TaskHarvest. Vanilla would cancel that break on every tick
 * without a held attack key, or continue it on a different block when the crosshair moves. */
@Mixin(MinecraftClient.class)
public abstract class TaskMiningMixin {
    @Inject(method = "handleBlockBreaking", at = @At("HEAD"), cancellable = true)
    private void minecraftAgentTaskBreak(boolean breaking, CallbackInfo ci) {
        if (AgentClient.taskActive()) ci.cancel();
    }

    @Inject(method = "doAttack", at = @At("HEAD"), cancellable = true)
    private void minecraftAgentTaskAttack(CallbackInfoReturnable<Boolean> ci) {
        if (AgentClient.taskActive()) ci.setReturnValue(false);
    }
}
