// Simple in-memory cache with in-flight request de-duplication.
class Cache {
    constructor() {
        this.store = new Map();
        this.pending = new Map();
        this.generation = 0;
    }

    async getOrSet(fetchFunction, key, duration = 3600) {
        const cached = this.store.get(key);
        if (cached && Date.now() < cached.expires) {
            return cached.value;
        }

        if (this.pending.has(key)) {
            return this.pending.get(key);
        }

        const generation = this.generation;
        let pending;
        pending = Promise.resolve()
            .then(fetchFunction)
            .then((value) => {
                // A clear() invalidates work that started before the clear.
                if (generation === this.generation) {
                    this.store.set(key, {
                        value,
                        expires: Date.now() + (duration * 1000)
                    });
                    this.cleanup();
                }
                return value;
            })
            .finally(() => {
                if (this.pending.get(key) === pending) {
                    this.pending.delete(key);
                }
            });

        this.pending.set(key, pending);
        return pending;
    }

    cleanup() {
        const now = Date.now();
        for (const [key, value] of this.store.entries()) {
            if (now >= value.expires) {
                this.store.delete(key);
            }
        }
    }

    clear() {
        this.generation += 1;
        this.store.clear();
        this.pending.clear();
    }
}

const cache = new Cache();

module.exports = {
    cache
};
