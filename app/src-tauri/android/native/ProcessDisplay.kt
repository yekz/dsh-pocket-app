package com.yekz.dshpocket.native

/** 只绑定当前回答的过程组。切换显示不触碰流的生命周期。 */
internal class ProcessDisplay(initial: Boolean, private val save: (Boolean) -> Unit) {
  var detailed = initial
    private set
  private val groups = mutableListOf<(Boolean) -> Unit>()

  fun bind(render: (Boolean) -> Unit) {
    groups.add(render)
    render(detailed)
  }

  fun toggle() {
    detailed = !detailed
    save(detailed)
    groups.forEach { it(detailed) }
  }

  fun nextRound() {
    groups.forEach { it(false) }
    groups.clear()
  }
}
