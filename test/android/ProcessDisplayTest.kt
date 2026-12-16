package com.yekz.dshpocket.native

// 用 kotlinc 与 ProcessDisplay.kt 一起编译，运行 ProcessDisplayTestKt。
fun main() {
  var saved: Boolean? = null
  fun open() = ProcessDisplay(saved ?: true) { saved = it }
  val page = open()
  val steps = mutableListOf<Boolean>()
  fun step() {
    val index = steps.size
    steps.add(false)
    page.bind { steps[index] = it }
  }
  step()
  step()
  check(steps == listOf(true, true))
  page.toggle()
  step()
  check(steps.none { it })
  check(!open().detailed)
  page.toggle()
  check(steps.all { it })
  page.nextRound()
  step()
  check(steps == listOf(false, false, false, true))
  page.toggle()
  page.toggle()
  check(steps == listOf(false, false, false, true))
  check(open().detailed)
  println("ProcessDisplay OK")
}
