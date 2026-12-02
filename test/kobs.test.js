const { test, describe } = require("node:test")
const assert = require("node:assert/strict")

console.info = () => {} // "Loading kobs"
const kobs = require("..")
const getStaticValue = require("../getStaticValue")
const {
  observable,
  autorun,
  transaction,
  observe,
  observeSync,
  repeatWhen,
  persistedObservable,
  Obs,
} = kobs

const nextTick = () => new Promise((resolve) => setTimeout(resolve))

describe("observable", () => {
  test("get / set", () => {
    const a = observable(1)
    assert.equal(a(), 1)
    a(2)
    assert.equal(a(), 2)
  })

  test("set sans changement de valeur relance quand même les autoruns", () => {
    const a = observable(1)
    let runs = 0
    autorun(() => {
      a()
      runs++
    })
    a(1)
    assert.equal(runs, 2)
  })

  test("onUnobserved est appelé quand le dernier autorun se désabonne", () => {
    let unobservedCalls = 0
    const obs = new Obs(1, () => unobservedCalls++)
    const cancel1 = autorun(() => obs.get())
    const cancel2 = autorun(() => obs.get())
    cancel1()
    assert.equal(unobservedCalls, 0)
    cancel2()
    assert.equal(unobservedCalls, 1)
  })
})

describe("computed", () => {
  test("est paresseux et mis en cache tant que ses dépendances ne changent pas", () => {
    const a = observable(1)
    let computes = 0
    const double = observable(() => {
      computes++
      return a() * 2
    })
    assert.equal(computes, 0)
    assert.equal(double(), 2)
    assert.equal(double(), 2)
    assert.equal(computes, 1)
    a(5)
    assert.equal(computes, 1) // pas de recalcul tant qu'on ne le lit pas
    assert.equal(double(), 10)
    assert.equal(computes, 2)
  })

  test("propage les changements aux autoruns qui le lisent", () => {
    const a = observable(1)
    const double = observable(() => a() * 2)
    const seen = []
    autorun(() => seen.push(double()))
    a(2)
    a(3)
    assert.deepEqual(seen, [2, 4, 6])
  })

  test("chaîne de computed", () => {
    const a = observable(1)
    const b = observable(() => a() + 1)
    const c = observable(() => b() * 10)
    const seen = []
    autorun(() => seen.push(c()))
    a(2)
    assert.deepEqual(seen, [20, 30])
  })

  test("une exception dans un computed ne corrompt pas le suivi des dépendances", () => {
    const a = observable(0)
    const failing = observable(() => {
      if (a() === 1) throw new Error("computed error")
      return a()
    })
    let runs = 0
    autorun(() => {
      try {
        failing()
      } catch (e) {}
      runs++
    })
    a(1)
    // une lecture hors autorun ne doit pas devenir une dépendance
    const other = observable(0)
    other()
    runs = 0
    other(1)
    assert.equal(runs, 0)
    a(2)
    assert.equal(failing(), 2)
    assert.equal(runs, 1)
  })

  test("une exception est mémorisée : relancée à chaque lecture sans recalcul, jusqu'au changement suivant", () => {
    const a = observable(1)
    let computes = 0
    const failing = observable(() => {
      computes++
      if (a() === 1) throw new Error("computed error")
      return a()
    })
    assert.throws(() => failing(), /computed error/)
    assert.throws(() => failing(), /computed error/)
    assert.equal(computes, 1)
    a(2)
    assert.equal(failing(), 2)
    assert.equal(computes, 2)
  })
})

describe("autorun", () => {
  test("s'exécute immédiatement puis à chaque changement d'une dépendance", () => {
    const a = observable(1)
    const seen = []
    autorun(() => seen.push(a()))
    a(2)
    assert.deepEqual(seen, [1, 2])
  })

  test("dépendances dynamiques : une dépendance qui n'est plus lue ne relance plus", () => {
    const cond = observable(true)
    const b = observable("b")
    const c = observable("c")
    const seen = []
    autorun(() => seen.push(cond() ? b() : c()))
    cond(false)
    b("b2") // n'est plus lue
    c("c2")
    assert.deepEqual(seen, ["b", "c", "c2"])
  })

  test("lecture hors autorun : pas de dépendance", () => {
    const a = observable(1)
    let runs = 0
    autorun(() => runs++)
    a()
    a(2)
    assert.equal(runs, 1)
  })

  test("unobserve : plus de relance", () => {
    const a = observable(1)
    let runs = 0
    const cancel = autorun(() => {
      a()
      runs++
    })
    cancel()
    a(2)
    assert.equal(runs, 1)
  })

  test("annulation pendant son propre run (cancel passé en argument)", () => {
    const a = observable(0)
    let runs = 0
    autorun((cancel) => {
      runs++
      if (a() === 1) cancel()
    })
    a(1)
    a(2)
    assert.equal(runs, 2)
  })

  test("autoruns imbriqués : chacun suit ses propres dépendances", () => {
    const outer = observable(1)
    const inner = observable(1)
    let outerRuns = 0
    let innerRuns = 0
    let cancelInner
    autorun(() => {
      outer()
      outerRuns++
      if (cancelInner) cancelInner()
      cancelInner = autorun(() => {
        inner()
        innerRuns++
      })
    })
    inner(2)
    assert.equal(outerRuns, 1)
    assert.equal(innerRuns, 2)
    outer(2)
    assert.equal(outerRuns, 2)
    assert.equal(innerRuns, 3)
  })

  test("argument after : exécuté après le run, sans suivi des dépendances", () => {
    const a = observable(1)
    const b = observable(1)
    let runs = 0
    const calls = []
    autorun(
      () => {
        a()
        runs++
      },
      "test",
      () => calls.push(b())
    )
    b(2) // lu dans after : pas une dépendance
    assert.equal(runs, 1)
    a(2)
    assert.deepEqual(calls, [1, 2])
  })
})

describe("transaction", () => {
  test("plusieurs set : un seul run des autoruns", () => {
    const a = observable(1)
    const b = observable(1)
    const seen = []
    autorun(() => seen.push(a() + b()))
    transaction(() => {
      a(2)
      b(3)
    })
    assert.deepEqual(seen, [2, 5])
  })

  test("transactions imbriquées : run à la fin de la plus externe", () => {
    const a = observable(1)
    const seen = []
    autorun(() => seen.push(a()))
    transaction(() => {
      a(2)
      transaction(() => a(3))
      assert.deepEqual(seen, [1])
      a(4)
    })
    assert.deepEqual(seen, [1, 4])
  })

  test("une exception dans la transaction ne bloque pas les set suivants", () => {
    const a = observable(1)
    const seen = []
    autorun(() => seen.push(a()))
    assert.throws(() =>
      transaction(() => {
        a(2)
        throw new Error("transaction error")
      })
    )
    a(3)
    assert.deepEqual(seen, [1, 2, 3])
  })
})

describe("set imbriqué (set dans un autorun pendant un flush)", () => {
  test("l'autorun dépendant est relancé avant le retour du set externe", () => {
    const a = observable(0)
    const b = observable(0)
    autorun(() => b(a() * 10))
    const seen = []
    autorun(() => seen.push(b()))
    a(1)
    assert.deepEqual(seen, [0, 10])
  })

  test("chaque autorun ne tourne qu'une fois par changement", () => {
    const a = observable(0)
    const other = observable(0)
    let setterRuns = 0
    let readerRuns = 0
    autorun(() => {
      setterRuns++
      if (a() === 1) other(1)
    })
    autorun(() => {
      a()
      readerRuns++
    })
    setterRuns = 0
    readerRuns = 0
    a(1)
    assert.equal(setterRuns, 1)
    assert.equal(readerRuns, 1)
  })

  test("un autorun désabonné pendant le flush n'est pas relancé", () => {
    const a = observable(0)
    const other = observable(0)
    let cancelled = false
    let runsAfterCancel = 0
    let cancelB
    autorun(() => {
      if (a() === 1 && !cancelled) {
        cancelB()
        cancelled = true
        other(1) // set imbriqué
      }
    })
    cancelB = autorun(() => {
      a()
      if (cancelled) runsAfterCancel++
    })
    a(1)
    assert.equal(runsAfterCancel, 0)
  })

  test("un composant démonté par son parent dans le même flush n'est pas relancé", () => {
    // reproduit un reaks/swap parent qui démonte un swap enfant, les deux dépendant du même observable
    const mode = observable("a")
    const log = []
    let cancelChild = null
    autorun(() => {
      if (cancelChild) {
        cancelChild()
        cancelChild = null
        log.push("child unmounted")
      }
      if (mode() === "a") {
        cancelChild = autorun(() => log.push("child run " + mode()))
      }
    })
    log.length = 0
    mode("b")
    assert.deepEqual(log, ["child unmounted"])
  })
})

describe("exceptions dans un autorun", () => {
  test("la première exception est relancée par le set", () => {
    const a = observable(0)
    autorun(() => {
      if (a() === 1) throw new Error("boom")
    })
    assert.throws(() => a(1), /boom/)
  })

  test("les autres autoruns du même flush s'exécutent quand même", () => {
    const a = observable(0)
    const seen = []
    autorun(() => {
      if (a() === 1) throw new Error("boom")
    })
    autorun(() => seen.push(a()))
    assert.throws(() => a(1))
    assert.deepEqual(seen, [0, 1])
  })

  test("un set suivant sans rapport ne relance pas l'autorun en échec", () => {
    const a = observable(0)
    const unrelated = observable(0)
    let failingRuns = 0
    autorun(() => {
      failingRuns++
      if (a() === 1) throw new Error("boom")
    })
    assert.throws(() => a(1))
    unrelated() // lecture hors autorun
    failingRuns = 0
    unrelated(1)
    unrelated(2)
    assert.equal(failingRuns, 0)
  })

  test("l'autorun en échec reste abonné à ses dépendances et peut se rétablir", () => {
    const a = observable(0)
    const seen = []
    autorun(() => {
      const v = a()
      if (v === 1) throw new Error("boom")
      seen.push(v)
    })
    assert.throws(() => a(1))
    a(2)
    assert.deepEqual(seen, [0, 2])
  })

  test("exception au premier run : levée par autorun, état global intact", () => {
    const a = observable(0)
    assert.throws(() =>
      autorun(() => {
        a()
        throw new Error("first run")
      })
    )
    const b = observable(0)
    const seen = []
    autorun(() => seen.push(b()))
    a() // lecture hors autorun
    b(1)
    assert.deepEqual(seen, [0, 1])
  })

  test("plusieurs exceptions : la première est relancée, les suivantes vont dans console.error", () => {
    const a = observable(0)
    autorun(() => {
      if (a() === 1) throw new Error("first")
    })
    autorun(() => {
      if (a() === 1) throw new Error("second")
    })
    const originalError = console.error
    const logged = []
    console.error = (err) => logged.push(err.message)
    try {
      assert.throws(() => a(1), /first/)
    } finally {
      console.error = originalError
    }
    assert.deepEqual(logged, ["second"])
  })
})

describe("utilitaires", () => {
  test("observeSync : callback synchrone avec nouvelle et ancienne valeur", () => {
    const a = observable(1)
    const calls = []
    observeSync(a, (newVal, oldVal) => calls.push([newVal, oldVal]))
    a(2)
    assert.deepEqual(calls, [
      [1, undefined],
      [2, 1],
    ])
  })

  test("observe : callback asynchrone, désabonnement", async () => {
    const a = observable(1)
    const calls = []
    const cancel = observe(a, (v) => calls.push(v))()
    assert.deepEqual(calls, [])
    await nextTick()
    assert.deepEqual(calls, [1])
    a(2)
    await nextTick()
    assert.deepEqual(calls, [1, 2])
    cancel()
    a(3)
    await nextTick()
    assert.deepEqual(calls, [1, 2])
  })

  test("repeatWhen : callback à chaque fois que la condition redevient vraie", async () => {
    const pending = observable(0)
    const handled = []
    const cancel = repeatWhen(
      () => pending(),
      (v) => {
        handled.push(v)
        pending(0)
      }
    )
    pending(1)
    await nextTick()
    pending(2)
    await nextTick()
    cancel()
    pending(3)
    await nextTick()
    assert.deepEqual(handled, [1, 2])
  })

  test("getStaticValue : lecture sans abonnement", () => {
    const a = observable(1)
    let runs = 0
    autorun(() => {
      getStaticValue(a)
      runs++
    })
    // getStaticValue lit dans son propre autorun, annulé aussitôt
    a(2)
    assert.equal(getStaticValue(a), 2)
    assert.equal(runs, 1)
  })

  test("persistedObservable : valeur relue depuis le localStorage", () => {
    const store = {}
    global.window = {
      localStorage: {
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => (store[k] = v),
      },
    }
    try {
      const p1 = persistedObservable("kobs-test", { x: 1 })
      assert.deepEqual(p1(), { x: 1 })
      p1({ x: 2 })
      const p2 = persistedObservable("kobs-test", { x: 1 })
      assert.deepEqual(p2(), { x: 2 })
    } finally {
      delete global.window
    }
  })
})
