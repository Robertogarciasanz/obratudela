/* =================================================================
   Funcionalidades globales para ObraTudela.com
   ================================================================= */

document.addEventListener('DOMContentLoaded', () => {

    /**
     * LÓGICA PARA EL BOTÓN "VOLVER ARRIBA"
     */
    const backToTopButton = document.getElementById('backToTop');

    if (backToTopButton) {
        // Mostrar/ocultar el botón al hacer scroll
        window.addEventListener('scroll', () => {
            if (window.scrollY > 300) {
                backToTopButton.classList.add('visible');
            } else {
                backToTopButton.classList.remove('visible');
            }
        });

        // Ocultar el botón cuando el footer es visible para evitar solapamiento
        const footer = document.querySelector('footer');
        if (footer) {
            const observer = new IntersectionObserver(([entry]) => {
                if (entry.isIntersecting) {
                    backToTopButton.style.opacity = '0';
                    backToTopButton.style.pointerEvents = 'none';
                } else {
                    backToTopButton.style.opacity = '';
                    backToTopButton.style.pointerEvents = '';
                }
            }, { threshold: 0.1 });
            observer.observe(footer);
        }

        // Scroll suave hacia arriba al hacer clic
        backToTopButton.addEventListener('click', (e) => {
            e.preventDefault();
            window.scrollTo({ top: 0, behavior: 'smooth' });
        });
    }

    /**
     * LÓGICA PARA NAVEGACIÓN UNIFICADA
     */
    const hamburgerBtn = document.getElementById('hamburgerMenu');
    const mobileMenuPanel = document.getElementById('mobileMenuPanel');

    if (hamburgerBtn && mobileMenuPanel) {
        // Abrir/cerrar menú móvil
        hamburgerBtn.addEventListener('click', () => {
            const isOpen = mobileMenuPanel.classList.toggle('open');
            hamburgerBtn.classList.toggle('open', isOpen);
            hamburgerBtn.setAttribute('aria-expanded', isOpen);
            document.body.style.overflow = isOpen ? 'hidden' : '';
        });

        const closeMenu = () => {
            mobileMenuPanel.classList.remove('open');
            hamburgerBtn.classList.remove('open');
            hamburgerBtn.setAttribute('aria-expanded', 'false');
            document.body.style.overflow = '';
        };

        // Cerrar menú al hacer clic en un enlace (para navegación en la misma página)
        mobileMenuPanel.querySelectorAll('a, button').forEach(link => {
            link.addEventListener('click', () => {
                closeMenu();
            });
        });
    }

    // Lógica para desplegables en escritorio
    document.querySelectorAll('.nav-dropdown').forEach(dropdown => {
        const toggle = dropdown.querySelector('.nav-dropdown-toggle');
        toggle.addEventListener('click', (e) => {
            e.preventDefault();
            dropdown.classList.toggle('open');
        });
    });

    // Cerrar desplegables al hacer clic fuera
    document.addEventListener('click', (e) => {
        if (!e.target.closest('.nav-dropdown')) {
            document.querySelectorAll('.nav-dropdown.open').forEach(d => d.classList.remove('open'));
        }
    });

    // Menú "Presupuestos"
    const presupuestos = document.getElementById('presupuestosDropdown');
    const botones = document.querySelectorAll('[data-presupuestos]');
    let botonUsado = null;
    const ponerPresupuestos = (abierto) => {
        if (!presupuestos) return;
        presupuestos.classList.toggle('active', abierto);
        botones.forEach(b => b.setAttribute('aria-expanded', abierto));
    };
    botones.forEach(boton => boton.addEventListener('click', () => {
        botonUsado = boton;
        ponerPresupuestos(!presupuestos.classList.contains('active'));
    }));
    document.addEventListener('click', (e) => {
        if (!e.target.closest('.presupuestos-dropdown, [data-presupuestos]')) ponerPresupuestos(false);
    });

    // Escape cierra cualquier menú abierto
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        document.querySelectorAll('.nav-dropdown.open').forEach(d => d.classList.remove('open'));
        if (presupuestos && presupuestos.classList.contains('active')) {
            ponerPresupuestos(false);
            if (botonUsado) botonUsado.focus();
        }
        if (mobileMenuPanel && mobileMenuPanel.classList.contains('open')) {
            hamburgerBtn.click();
            hamburgerBtn.focus();
        }
    });
});