console.info("Loading kobs")

// const log = console.log
const log = () => {}
const last = (array) => array[array.length - 1]
const difference = function difference(setA, setB) {
  setB.forEach((elm) => setA.delete(elm))
  return setA
}

let autorunsNeedingRun = new Set()
let maybeUnobserved = new Set()
let currentlyRunningStack = []
let transactionLevel = 0

// exécute les autoruns marqués stale, puis notifie les observables qui ne sont plus observés
// - la liste est vidée avant d'être parcourue : une exception ne la laisse pas en place (sinon chaque set suivant, même sans rapport, relancerait les autoruns en échec)
// - chaque autorun est isolé : une exception n'empêche pas les autres de s'exécuter (DOM cohérent) ; la première est relancée à la fin
// - un autorun désabonné (ex : composant démonté par un autre autorun du même flush) ou déjà recalculé (set imbriqué) n'est pas relancé
const runPendingAutoruns = () => {
  let hasError = false
  let firstError
  while (autorunsNeedingRun.size) {
    const autoruns = autorunsNeedingRun
    autorunsNeedingRun = new Set()
    autoruns.forEach((autorun) => {
      if (autorun.disposed || !autorun.stale) return
      try {
        autorun.compute(autorun.unobserve)
      } catch (err) {
        if (!hasError) {
          hasError = true
          firstError = err
        } else {
          console.error(err)
        }
      }
    })
  }
  const unobserved = maybeUnobserved
  maybeUnobserved = new Set()
  unobserved.forEach((obs) => obs.notifyIfUnobserved())
  if (hasError) throw firstError
}

const endTransaction = () => {
  transactionLevel--
  if (transactionLevel === 0) runPendingAutoruns()
}

exports.observable = (arg, name) => {
  if (typeof arg === "function") {
    const obs = new exports.Computed(arg, null, null, name)
    return () => obs.get()
  } else {
    const obs = new exports.Obs(arg, null, null, name)
    return function (arg) {
      return arguments.length ? obs.set(arg) : obs.get()
    }
  }
}

exports.Obs = function (initValue, onUnobserved, onObserved, name) {
  this.name = name
  this.value = initValue
  this.observers = new Set()
  this.onUnobserved = onUnobserved
}
Object.assign(exports.Obs.prototype, {
  set: function (newValue) {
    transactionLevel++
    try {
      this.value = newValue
      log("source changed", this.name)
      this.observers.forEach((observer) => observer.markStale())
    } finally {
      endTransaction()
    }
  },
  get: function () {
    const currentlyRunning = last(currentlyRunningStack)
    if (currentlyRunning && !currentlyRunning.deps.has(this)) {
      currentlyRunning.deps.add(this)
      this.observers.add(currentlyRunning)
      log("adding deps from source", this.name, "to", currentlyRunning.name)
    }
    return this.value
  },
  removeObserver: function (observer) {
    log("removing deps from source", this.name, "to", observer.name)
    this.observers.delete(observer)
    log("observers of", this.name, this.observers.size, this.observers)
    if (this.observers.size === 0) maybeUnobserved.add(this)
  },
  notifyIfUnobserved: function () {
    // after running all autorun, if this.observers is still empty, we can notify that we are unobserved
    if (this.onUnobserved && this.observers.size === 0) {
      log("notify unobserved", this.name)
      this.onUnobserved()
    }
  },
})

exports.Computed = function (fn, onUnobserved, onObserved, name) {
  this.name = name
  this.stale = true
  this.observers = new Set()
  this.deps = new Set()
  this.fn = fn
}
Object.assign(exports.Computed.prototype, {
  markStale: function () {
    if (this.stale) return // pas besoin de recommencer si on a déjà été marqué stale
    this.stale = true
    log(this.name, "computed marked stale")
    this.observers.forEach((observer) => observer.markStale())
  },
  compute: function () {
    log("computing", this.name)
    this.oldDeps = this.deps
    this.deps = new Set()
    currentlyRunningStack.push(this)
    // une exception est mémorisée et relancée à chaque lecture jusqu'au prochain changement d'une dépendance :
    // le computed doit repasser à stale = false, sinon markStale ne notifierait plus jamais ses observateurs
    try {
      this.value = this.fn()
      this.hasError = false
      this.error = undefined
    } catch (err) {
      this.value = undefined
      this.hasError = true
      this.error = err
    } finally {
      currentlyRunningStack.pop()
    }
    this.stale = false
    difference(this.oldDeps, this.deps).forEach((dep) =>
      dep.removeObserver(this)
    )
  },
  removeObserver: function (observer) {
    log("removing deps from computed", this.name, "to", observer.name)
    this.observers.delete(observer)
    if (this.observers.size === 0) {
      this.deps.forEach((dep) => dep.removeObserver(this))
      this.stale = true // déclenche le recomputing lors de la prochaine observation
    }
  },
  get: function () {
    const currentlyRunning = last(currentlyRunningStack)
    if (currentlyRunning && !currentlyRunning.deps.has(this)) {
      currentlyRunning.deps.add(this)
      this.observers.add(currentlyRunning)
      log("adding deps from computed", this.name, "to", currentlyRunning.name)
    }
    if (this.stale) this.compute()
    if (this.hasError) throw this.error
    return this.value
  },
})

const autorun = (exports.autorun = (fn, name, after) => {
  const me = {
    name,
    deps: new Set(),
    stale: false,
    disposed: false,
    markStale: () => {
      log("autorun marked stale", name)
      me.stale = true
      autorunsNeedingRun.add(me)
    },
  }
  me.unobserve = () => {
    log("cancelling", name)
    me.disposed = true
    if (last(currentlyRunningStack) === me) {
      me.canceledDuringRun = true
      log("canceling during run", name)
    } else {
      me.deps.forEach((dep) => dep.removeObserver(me))
      autorunsNeedingRun.delete(me)
      me.deps = new Set()
      maybeUnobserved.forEach((obs) => obs.notifyIfUnobserved())
      maybeUnobserved = new Set()
      log("cancelled", name)
    }
  }
  me.compute = (cancel) => {
    log("computing autorun", name)
    me.stale = false
    me.oldDeps = me.deps
    me.deps = new Set()
    currentlyRunningStack.push(me)
    try {
      fn(cancel)
    } finally {
      // même en cas d'exception : sinon les lectures faites ensuite hors autorun deviendraient des dépendances de cet autorun
      currentlyRunningStack.pop()
      me.cleanupAfterRun()
    }
    if (after) after() // éxécuté en synchrone mais sans tracking des dépendances
  }
  me.cleanupAfterRun = () => {
    if (me.canceledDuringRun || me.disposed) {
      // si on a été annulé en cours de run, il faut vider la liste des dépendances qui se sont auto enregistrées
      me.deps.forEach((dep) => dep.removeObserver(me))
      autorunsNeedingRun.delete(me)
      me.deps = new Set()
      me.canceledDuringRun = false
      log("autorun cancelled during run", name)
    }
    difference(me.oldDeps, me.deps).forEach((dep) => dep.removeObserver(me))
  }
  me.compute(me.unobserve)
  return me.unobserve
})

exports.transaction = (fn) => {
  transactionLevel++
  try {
    fn()
  } finally {
    endTransaction()
  }
}

// permet d'éxécuter une fonction en continu dès que la condition est vraie
// si la fonction retourne un promise, la prochaine itération attend qu'il soit terminé (résolu ou rejeté)
exports.repeatWhen = (canRun, cb, name) => {
  let cancel
  let repeat = true
  const autorunFn = (internalCancel) => {
    const canRunValue = canRun()
    if (!canRunValue) return
    log("repeatWhen condition truthy", { name, canRunValue })
    internalCancel() // on se désabonne avant d'exécuter le callback pour être sûr de ne déclencher qu'un run à la fois
    // peut-être pas très logique de renvoyer la valeur du canRun dans le cb mais c'est pratique quand on veut exécuter le cb avec le résultat (truthy) du canRun
    // on execute le cb en asynchrone au cas où il ferait une mutation pour ne pas déclencher en boucle
    Promise.resolve()
      .then(() => cb(canRunValue))
      .then(() => {
        if (!repeat) return log("repeatWhen canceled", name)
        cancel = autorun(autorunFn, "repeatWhenAgain") // puis on se réabonne après le run (en asynchrone), pour déclencher le suivant
      })
  }
  cancel = autorun(autorunFn, "repeatWhenInit")
  return () => {
    cancel && cancel()
    repeat = false
  }
}

exports.observeSync = function (obs, cb) {
  let oldVal, newVal
  return autorun(
    () => {
      newVal = obs()
    },
    null,
    () => {
      cb(newVal, oldVal)
      oldVal = newVal
    }
  )
}
// asynchronous version of observe
exports.observe = function (obs, cb) {
  return () =>
    autorun(function () {
      const v = obs()
      setTimeout(() => cb(v))
    })
}

// persiste la valeur dans le local storage
// initValue n'est utilisée que si l'observbale n'a jamais été persisté
exports.persistedObservable = function (name, initValue) {
  const json = window.localStorage.getItem(name)
  const value = json ? JSON.parse(json) : initValue
  const obs = new exports.Obs(value, null, null, name)
  const setAndPersist = (newValue) => {
    window.localStorage.setItem(name, JSON.stringify(newValue))
    obs.set(newValue)
  }
  return function (arg) {
    return arguments.length ? setAndPersist(arg) : obs.get()
  }
}
